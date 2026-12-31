/*
  Author: Runor Ewhro
  description: the app's api worker: routes /api/* to the app's routes and /api/lb/* to the leaderboard's, wraps responses in the json envelope with cors, reads
               cards from the lb-read queue and its dead letters, and runs the scheduled passes
               (leaderboard/features/upkeep/maintain.ts, leaderboard/features/upkeep/watch.ts, platform/features/discord/roles.ts).
*/

import { reasonText } from '@lb/contract/messages'
import type { ApiEnv } from '../env.ts'
import { registerLeaderboard } from '../leaderboard/features/register.ts'
import { HttpError, errorResponse, json, preflight, withCors } from '../platform/http/envelope.ts'
import { API_PREFIX, LEGACY_PREFIX, Router, type ApiServices, type Route } from '../platform/http/router.ts'
import { withSlowSql } from '../platform/http/slowSql.ts'
import { spareCopy } from '../platform/http/cache.ts'
import { gate } from '../platform/http/gate.ts'
import { isTransient, worthRepeating } from '../platform/shared/retry.ts'
import { activeNotices, noteUpkeep, serviceRecord } from '../platform/shared/status.ts'
import { governorOf } from '../leaderboard/shared/governor.ts'
import { inRequestScope } from '../platform/shared/requestScope.ts'
import { carryCookies } from '../platform/auth/cookies.ts'
import type { ReadMessage } from '../leaderboard/shared/messages.ts'
import { paceState, serving } from '../leaderboard/board/pace.ts'
import { syncRoles } from '../platform/features/discord/roles.ts'
import { routes as cardRoutes } from '../leaderboard/features/submissions/routes.ts'
import { routes as accountRoutes } from '../platform/features/account/routes.ts'
import { routes as claimRoutes } from '../leaderboard/features/people/claim.ts'
import { routes as signInRoutes } from '../platform/features/account/signIn.ts'
import { routes as discordRoutes } from '../platform/features/discord/roles.ts'
import { routes as documentRoutes } from '../platform/features/documents/routes.ts'
import { routes as mediaRoutes } from '../platform/features/media/routes.ts'
import { routes as followRoutes } from '../leaderboard/features/social/follows.ts'
import { routes as bookmarkRoutes } from '../leaderboard/features/social/bookmarks.ts'
import { routes as presetRoutes } from '../leaderboard/features/presets/routes.ts'
import { routes as appealRoutes } from '../platform/features/moderation/appeals.ts'
import { routes as notificationRoutes } from '../platform/features/social/notifications.ts'
import { routes as blockRoutes } from '../platform/features/social/blocks.ts'
import { routes as buildRoutes } from '../leaderboard/features/builds/routes.ts'
import { routes as profileRoutes } from '../leaderboard/features/people/routes.ts'
import { routes as boardRoutes } from '../leaderboard/features/boards/routes.ts'
import { routes as activityRoutes } from '../leaderboard/features/activity/routes.ts'
import { routes as reportRoutes } from '../leaderboard/features/moderation/reports.ts'
import { routes as healthRoutes } from '../leaderboard/features/moderation/health.ts'
import { routes as staffSubmissionRoutes } from '../leaderboard/features/moderation/submissions.ts'
import { routes as sanctionRoutes } from '../platform/features/moderation/sanctions.ts'
import { routes as historyRoutes } from '../leaderboard/features/moderation/history.ts'
import { routes as roleRoutes } from '../platform/features/moderation/roles.ts'
import { routes as actingRoutes } from '../platform/features/moderation/acting.ts'
import { routes as reviewRoutes } from '../platform/features/moderation/review.ts'
import { routes as staffBuildRoutes } from '../leaderboard/features/moderation/builds.ts'
import { routes as seedRoutes } from '../leaderboard/features/devdata/seed.ts'
import { routes as transferRoutes } from '../leaderboard/features/devdata/transfer.ts'
import { routes as rolloutRoutes } from '../leaderboard/features/rulesets/rollouts.ts'
import { routes as governorRoutes } from '../leaderboard/features/rulesets/governor/routes.ts'
import { routes as benchmarkRoutes } from '../leaderboard/features/rulesets/benchmarks.ts'
import { routes as rulesetRoutes } from '../leaderboard/features/rulesets/lifecycle.ts'
import { routes as checkRoutes } from '../leaderboard/features/rulesets/checks.ts'
import { routes as serviceRoutes } from '../platform/features/service/routes.ts'
import { routes as aiRoutes } from '../platform/features/ai/routes.ts'
import { shareRoutes } from '../platform/features/shares/routes.ts'
import { googleRoutes } from '../platform/features/google/routes.ts'
import { accountDriveRoutes } from '../platform/features/google/accountDrive.ts'
import { routes as recoveryRoutes } from '../leaderboard/features/service/recovery.ts'
import { consumeReads, settleDeadReads } from '../leaderboard/features/read/queue.ts'
import { BACKUP_HOUR, backUpObjects } from '../leaderboard/features/upkeep/backups.ts'
import { maintain } from '../leaderboard/features/upkeep/maintain.ts'
import { report, watchHourly, watchOften } from '../leaderboard/features/upkeep/watch.ts'

const READ_DLQ = 'lb-read-dlq'

// register the leaderboard's platform extensions before any route runs
registerLeaderboard()

// a health check without storage access, read by dev's watchdog (tools/dev-wrangler.mjs)
const systemRoutes: Route[] = [['GET', '/healthz', async ({ now }) => json({ ok: true, ...paceState(now) })]]

// the app's routes, at /api
const platformRoutes: Route[] = [
  ...systemRoutes,
  ...accountRoutes,
  ...signInRoutes,
  ...discordRoutes,
  ...documentRoutes,
  ...mediaRoutes,
  ...appealRoutes,
  ...notificationRoutes,
  ...blockRoutes,
  ...serviceRoutes,
  ...aiRoutes,
  ...shareRoutes,
  ...googleRoutes,
  ...accountDriveRoutes,
  ...sanctionRoutes,
  ...roleRoutes,
  ...actingRoutes,
  ...reviewRoutes,
]

// the leaderboard's routes, at /api/lb
const leaderboardRoutes: Route[] = [
  ...cardRoutes,
  ...claimRoutes,
  ...followRoutes,
  ...bookmarkRoutes,
  ...presetRoutes,
  ...buildRoutes,
  ...profileRoutes,
  ...boardRoutes,
  ...recoveryRoutes,
  ...activityRoutes,
  ...reportRoutes,
  ...healthRoutes,
  ...staffSubmissionRoutes,
  ...historyRoutes,
  ...staffBuildRoutes,
  ...seedRoutes,
  ...transferRoutes,
  ...rolloutRoutes,
  ...governorRoutes,
  ...benchmarkRoutes,
  ...rulesetRoutes,
  ...checkRoutes,
]

// /api: the app's routes; the first mounted match handles a path
export const appRouter = new Router().mount(platformRoutes)
// /api/lb: the leaderboard's routes, the part a notice can cover alone, then the app's routes again for the clients,
// the tools and Cloudflare Access (/api/lb/admin) that call them under /api/lb
export const router = new Router().mount(leaderboardRoutes, { part: 'leaderboard' }).mount(platformRoutes)

// the staff routes at two paths with the same handlers: /admin, behind Cloudflare Access for the tools, and /staff,
// for signed-in staff in the app. each handler checks its permission (platform/auth/staff.ts staffOf)
const routeOf = (path: string): string => path.startsWith('/staff/') ? `/admin/${path.slice('/staff/'.length)}` : path

export async function handle(request: Request, env: ApiEnv, ctx: ExecutionContext,
  options: { now?: number; services?: ApiServices } = {}): Promise<Response> {
  // every handler receives one request timestamp, for consistent expiry and audit comparisons
  const now = options.now ?? Date.now()
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return preflight(request, env.APP_ORIGIN)
  let response: Response
  try {
    const [prefix, mounted] = url.pathname.startsWith(`${LEGACY_PREFIX}/`) ? [LEGACY_PREFIX, router]
      : url.pathname.startsWith(`${API_PREFIX}/`) ? [API_PREFIX, appRouter] : [null, null]
    if (!prefix) throw new HttpError('not_found', 'no such route')
    const path = routeOf(url.pathname.slice(prefix.length))
    const { handler, params, writes, part } = mounted.match(request.method, path)
    const context = { request, env, ctx, url, params, now, services: options.services ?? {} }
    // a scope per request, with the curator of an acting session
    response = await inRequestScope(async () => {
      await gate(context, path, writes, part)
      try {
        return await handler(context)
      } catch (error) {
        // retry a read-only board call once when a deploy or a dropped connection interrupts it
        if (writes || !worthRepeating(error)) throw error
        return handler(context)
      }
    })
  } catch (error) {
    if (error instanceof HttpError) response = errorResponse(error)
    else if (isTransient(error)) {
      console.error('storage down', url.pathname, error)
      // a public read is answered with its last copy
      response = (request.method === 'GET' ? await spareCopy(url).catch(() => null) : null)
        ?? errorResponse(new HttpError('unavailable', reasonText('unavailable'), { retryAfter: 30 }))
    } else {
      console.error('unhandled', error)
      response = errorResponse(new HttpError('internal', 'something broke on our end (x_x)'))
    }
  }
  return carryCookies(request, withCors(response, request, env.APP_ORIGIN))
}

// dev-sweep's window: resume a job idle for this long after a hot reload
const DEV_STALL_MS = 3 * 60_000
// the five-minute cron in wrangler.jsonc: due discord role rows and the alerts
const ROLE_CRON = '*/5 * * * *'

export default {
  // counted in pace.ts: a board in this isolate pauses its heavy background steps while a request runs
  fetch: (request, env, ctx) => serving(async () => {
    const started = Date.now()
    const response = await handle(request, withSlowSql(env, `${request.method} ${new URL(request.url).pathname}`), ctx)
    // server time for the app's timing logs; workerd's clock advances only across I/O, so it measures waits on boards and
    // D1 and excludes synchronous work
    if (response.status === 101) return response
    const timed = new Response(response.body, response)
    timed.headers.append('server-timing', `app;dur=${Date.now() - started}`)
    return timed
  }),
  queue: (batch, env) => batch.queue === READ_DLQ
    ? settleDeadReads(batch as MessageBatch<ReadMessage>, env, Date.now())
    : consumeReads(batch as MessageBatch<ReadMessage>, env),
  // local dev only: dev:full calls /__scheduled?cron=startup when wrangler is up, and every unfinished job resumes,
  // because a restart drops the local queue
  scheduled: async (controller, env) => {
    const now = Date.now()
    const service = await serviceRecord(env, now)
    if (service.freeze) {
      console.log('frozen, cron skipped', controller.cron)
      return
    }
    // alerts wait for planned work to end, because planned work breaks checks
    const watching = !activeNotices(service, now).some((notice) => notice.kind === 'maintenance')
    if (controller.cron === ROLE_CRON) {
      // the rollout governor schedules its own alarm; this tick restarts a lost one
      await governorOf(env)?.tick().catch((error: unknown) => console.error('rollout governor tick failed', error))
      if (watching) await report(env, 'often', await watchOften(env, now), now)
      console.log('discord roles', JSON.stringify(await syncRoles(env, now)))
      return
    }
    // local dev only (tools/dev-sweep.mjs): 'startup' resumes everything, and 'dev' runs every few minutes with a short
    // window, because hot reloads drop the local queue
    const stallMs = controller.cron === 'startup' ? 0 : controller.cron === 'dev' ? DEV_STALL_MS : undefined
    const upkeep = await maintain(withSlowSql(env, `maintenance ${controller.cron}`), now, stallMs === undefined ? {} : { stallMs })
    console.log('maintenance', JSON.stringify(upkeep))
    await noteUpkeep(env, { at: Date.now(), failed: upkeep.failed })
    if (stallMs === undefined && env.BACKUPS && new Date(now).getUTCHours() === BACKUP_HOUR) {
      const copy = await backUpObjects(env, now).catch((error: unknown) => { console.error('objects not copied', error); return null })
      if (copy) console.log('objects copied', Object.keys(copy.objects).length, 'failed', copy.failed.join(', ') || 'none')
    }
    if (watching && stallMs === undefined) await report(env, 'hourly', await watchHourly(env, upkeep, now), now)
  },
} satisfies ExportedHandler<ApiEnv, ReadMessage>
