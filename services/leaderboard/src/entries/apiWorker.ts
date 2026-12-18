/*
  Author: Runor Ewhro
  description: the api worker: routes /api/lb/* to the features, wraps responses in the json envelope with cors, reads
               cards from the lb-read queue and its dead letters, and runs the scheduled passes
               (features/upkeep/maintain.ts, features/discord/roles.ts).
*/

import type { ApiEnv } from '../env.ts'
import { HttpError, errorResponse, json, preflight, withCors } from '../http/envelope.ts'
import { API_PREFIX, Router, type ApiServices, type Route } from '../http/router.ts'
import { withSlowSql } from '../http/slowSql.ts'
import { inRequestScope } from '../shared/requestScope.ts'
import type { ReadMessage } from '../shared/messages.ts'
import { paceState, serving } from '../board/pace.ts'
import { syncRoles } from '../features/discord/roles.ts'
import { routes as cardRoutes } from '../features/cards/routes.ts'
import { routes as accountRoutes } from '../features/account/routes.ts'
import { routes as signInRoutes } from '../features/account/signIn.ts'
import { routes as discordRoutes } from '../features/discord/roles.ts'
import { routes as documentRoutes } from '../features/documents/routes.ts'
import { routes as mediaRoutes } from '../features/media/routes.ts'
import { routes as followRoutes } from '../features/social/follows.ts'
import { routes as bookmarkRoutes } from '../features/social/bookmarks.ts'
import { routes as presetRoutes } from '../features/presets/routes.ts'
import { routes as appealRoutes } from '../features/moderation/appeals.ts'
import { routes as notificationRoutes } from '../features/social/notifications.ts'
import { routes as buildRoutes } from '../features/builds/routes.ts'
import { routes as profileRoutes } from '../features/people/routes.ts'
import { routes as boardRoutes } from '../features/boards/routes.ts'
import { routes as activityRoutes } from '../features/activity/routes.ts'
import { routes as reportRoutes } from '../features/moderation/reports.ts'
import { routes as healthRoutes } from '../features/moderation/health.ts'
import { routes as staffCardRoutes } from '../features/moderation/cards.ts'
import { routes as sanctionRoutes } from '../features/moderation/sanctions.ts'
import { routes as historyRoutes } from '../features/moderation/history.ts'
import { routes as roleRoutes } from '../features/moderation/roles.ts'
import { routes as actingRoutes } from '../features/moderation/acting.ts'
import { routes as reviewRoutes } from '../features/moderation/review.ts'
import { routes as staffBuildRoutes } from '../features/moderation/builds.ts'
import { routes as seedRoutes } from '../features/devdata/seed.ts'
import { routes as transferRoutes } from '../features/devdata/transfer.ts'
import { routes as rolloutRoutes } from '../features/rulesets/rollouts.ts'
import { routes as benchmarkRoutes } from '../features/rulesets/benchmarks.ts'
import { routes as rulesetRoutes } from '../features/rulesets/lifecycle.ts'
import { routes as checkRoutes } from '../features/rulesets/checks.ts'
import { consumeReads, settleDeadReads } from '../features/read/queue.ts'
import { maintain } from '../features/upkeep/maintain.ts'

const READ_DLQ = 'lb-read-dlq'

// a health check without storage access, read by dev's watchdog (tools/dev-wrangler.mjs)
const systemRoutes: Route[] = [['GET', '/healthz', async ({ now }) => json({ ok: true, ...paceState(now) })]]

// every feature's routes; the first mounted match handles a path
export const router = new Router().mount([
  ...cardRoutes,
  ...accountRoutes,
  ...signInRoutes,
  ...discordRoutes,
  ...documentRoutes,
  ...mediaRoutes,
  ...followRoutes,
  ...bookmarkRoutes,
  ...presetRoutes,
  ...appealRoutes,
  ...notificationRoutes,
  ...buildRoutes,
  ...profileRoutes,
  ...boardRoutes,
  ...systemRoutes,
  ...activityRoutes,
  ...reportRoutes,
  ...healthRoutes,
  ...staffCardRoutes,
  ...sanctionRoutes,
  ...historyRoutes,
  ...roleRoutes,
  ...actingRoutes,
  ...reviewRoutes,
  ...staffBuildRoutes,
  ...seedRoutes,
  ...transferRoutes,
  ...rolloutRoutes,
  ...benchmarkRoutes,
  ...rulesetRoutes,
  ...checkRoutes,
])

// the staff routes at two paths with the same handlers: /admin, behind Cloudflare Access for the tools
// (tools/lb.mjs), and /staff, for signed-in staff in the app. each handler checks its permission (auth/staff.ts
// staffOf)
const routeOf = (path: string): string => path.startsWith('/staff/') ? `/admin/${path.slice('/staff/'.length)}` : path

export async function handle(request: Request, env: ApiEnv, ctx: ExecutionContext,
  options: { now?: number; services?: ApiServices } = {}): Promise<Response> {
  // every handler receives one request timestamp, for consistent expiry and audit comparisons
  const now = options.now ?? Date.now()
  const url = new URL(request.url)
  if (request.method === 'OPTIONS') return preflight(request, env.APP_ORIGIN)
  let response: Response
  try {
    if (!url.pathname.startsWith(`${API_PREFIX}/`)) throw new HttpError('not_found', 'no such route')
    const { handler, params } = router.match(request.method, routeOf(url.pathname.slice(API_PREFIX.length)))
    // a scope per request, with the curator of an acting session
    response = await inRequestScope(() => handler({ request, env, ctx, url, params, now, services: options.services ?? {} }))
  } catch (error) {
    if (error instanceof HttpError) response = errorResponse(error)
    else {
      console.error('unhandled', error)
      response = errorResponse(new HttpError('internal', 'something broke on our end (x_x)'))
    }
  }
  return withCors(response, request, env.APP_ORIGIN)
}

// dev-sweep's window: resume a job idle for this long after a hot reload
const DEV_STALL_MS = 3 * 60_000
// the five-minute cron in wrangler.jsonc: due discord role rows only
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
    if (controller.cron === ROLE_CRON) {
      console.log('discord roles', JSON.stringify(await syncRoles(env, Date.now())))
      return
    }
    // local dev only (tools/dev-sweep.mjs): 'startup' resumes everything, and 'dev' runs every few minutes with a short
    // window, because hot reloads drop the local queue
    const stallMs = controller.cron === 'startup' ? 0 : controller.cron === 'dev' ? DEV_STALL_MS : undefined
    console.log('maintenance', JSON.stringify(await maintain(withSlowSql(env, `maintenance ${controller.cron}`), Date.now(), stallMs === undefined ? {} : { stallMs })))
  },
} satisfies ExportedHandler<ApiEnv, ReadMessage>
