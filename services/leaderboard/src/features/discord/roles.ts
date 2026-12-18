/*
  Author: Runor Ewhro
  description: discord linked roles: stores a connecting member's tokens and pushes their tier, the role connection
               value ('tier') that role requirements compare.
*/

// discord opens GET /discord/roles/connect (the app's verification url), and the callback stores the tokens
// a tier is from the account's best listed build score: 2 at SOLON?! (150), 1 at SON?! (140), else 0, also for an id
//   without an account or with a suspended or banned one
// the five-minute cron checks due rows (marked by account and board changes), and the hourly upkeep rechecks the
//   oldest rows for score changes from rescores and rollouts; a row is pushed when its tier differs from the last one
//   accepted
// an unchanged row's tokens are refreshed a day before expiry, and a refused refresh deletes the row

import type { ApiEnv } from '../../env.ts'
import { HttpError, clientIp, json, redirect } from '../../http/envelope.ts'
import { randomToken } from '../../shared/ids.ts'
import { seal, unseal } from '../../auth/seal.ts'
import { blocking } from '../../db/sanctions.ts'
import { insertOAuthStateStatement, takeOAuthState } from '../../db/accounts.ts'
import {
  checkedStatement, deleteRoleStatement, retryStatement, roleCounts, roleRowsOf, roleRowsToSync, setTokensStatement, upsertRoleStatement,
  type RoleRow,
} from '../../db/discordRoles.ts'
import { isOpen, rowsOf } from '../people/crossBoard.ts'
import { API_PREFIX, type RouteContext, type Route } from '../../http/router.ts'
import { authorize } from '../../auth/staff.ts'
import { discordApi, discordConfigured, type DiscordApi, type Grant, type MetadataRecord } from '../../clients/discord.ts'
import { rateLimit } from '../../http/rateLimit.ts'
import { stateHash } from '../../auth/oauth.ts'

// tiers by best build score, highest first, at the SOLON?! and SON?! steps of the grade ladder
// (src/domain/evaluation/grades.ts GRADE_LADDER)
export const TIERS = [
  { tier: 2, min: 150, grade: 'SOLON?!', word: 'solon' },
  { tier: 1, min: 140, grade: 'SON?!', word: 'son' },
] as const

export const tierOf = (score: number | null): number => score == null ? 0 : TIERS.find((step) => score >= step.min)?.tier ?? 0

// the app's role connection metadata: one integer a role requirement matches exactly
export const METADATA: MetadataRecord[] = [{ type: 3, key: 'tier', name: 'Build tier',
  description: '2: best leaderboard build is SOLON?! (score 150+). 1: best build is SON?! (140 to 149). 0: neither.' }]

const PLATFORM = 'thewuwacalculator'
// the oauth_states provider of a pending connect, which sign-in refuses
const CONNECT_STATE = 'discord_roles'
// the auth/seal.ts purpose of the stored tokens
const SEAL = 'discord-roles'
const STATE_TTL_MS = 10 * 60 * 1000
// an access token within this time of expiry is refreshed before a push
const REFRESH_EARLY_MS = 60_000
const HOUR_MS = 3_600_000
// the time before expiry at which an unchanged row's tokens are refreshed (discord's access tokens last 7 days); the
// refused refresh of a member who removed the app deletes the row within about a week
const RENEW_BEFORE_MS = 24 * HOUR_MS

// rows read and pushes sent per pass; a push is up to three discord calls (refresh, push, push again after a refused
// token), which fits a worker's subrequest limit with the board reads
const SYNC_ROWS = 500
const SYNC_PUSHES = 40

type SyncEnv = Pick<ApiEnv, 'LB' | 'BOARDS' | 'SESSION_KEY'>

export interface SyncReport {
  checked: number
  pushed: number
  // unchanged rows whose tokens were refreshed
  renewed: number
  // rows deleted: the member removed the app from discord, or the tokens cannot be unsealed
  dropped: number
  failed: number
  // discord rate limited a push, which ended the pass
  limited: boolean
}

// the role connection for one discord id
interface Target {
  tier: number
  accountId: string | null
  slug: string | null
}

const apiOf = (context: RouteContext): DiscordApi => context.services.discord ?? discordApi(context.env)
const callbackUri = (env: Pick<ApiEnv, 'APP_ORIGIN'>) => `${env.APP_ORIGIN}${API_PREFIX}/discord/roles/callback`

// the tier of each discord id: the best open build score across the uids of the account with that discord login
async function targetsOf(env: SyncEnv, ids: string[], now: number): Promise<Map<string, Target>> {
  const db = env.LB
  const targets = new Map<string, Target>(ids.map((id) => [id, { tier: 0, accountId: null, slug: null }]))
  if (!ids.length) return targets
  const { results: logins } = await db.prepare(`SELECT l.subject, l.account_id, s.slug FROM account_logins l
    LEFT JOIN account_slugs s ON s.account_id = l.account_id AND s.until IS NULL
    WHERE l.provider = 'discord' AND l.subject IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
    .all<{ subject: string; account_id: string; slug: string | null }>()
  const accounts = JSON.stringify([...new Set(logins.map((login) => login.account_id))])
  const [{ results: listed }, { results: stopped }] = await Promise.all([
    db.prepare(`SELECT u.account_id, b.listed FROM account_uids u JOIN player_boards b ON b.uid = u.uid
      WHERE u.account_id IN (SELECT value FROM json_each(?)) AND b.listed IS NOT NULL`).bind(accounts)
      .all<{ account_id: string; listed: string }>(),
    db.prepare(`SELECT DISTINCT x.subject_id FROM sanctions x WHERE x.subject_kind = 'account'
      AND x.subject_id IN (SELECT value FROM json_each(?1)) AND ${blocking('x', '?2')}`).bind(accounts, now)
      .all<{ subject_id: string }>(),
  ])
  // player_boards.listed is the uid's best listed build on each board, and the board row has its live score
  const rows = await rowsOf(env, listed.map((row) => row.listed))
  const best = new Map<string, number>()
  for (const { account_id: accountId, listed: buildId } of listed) {
    const row = rows.get(buildId)
    if (!isOpen(row) || row.score == null) continue
    best.set(accountId, Math.max(best.get(accountId) ?? -Infinity, row.score))
  }
  const blocked = new Set(stopped.map((row) => row.subject_id))
  for (const login of logins) {
    targets.set(login.subject, { accountId: login.account_id, slug: login.slug,
      tier: blocked.has(login.account_id) ? 0 : tierOf(best.get(login.account_id) ?? null) })
  }
  return targets
}

// pushes the tiers of `rows` that differ from the last accepted ones, at most `pushes`; the rest stay due
async function syncRows(env: SyncEnv, rows: RoleRow[], now: number, api: DiscordApi, pushes: number): Promise<{ report: SyncReport; targets: Map<string, Target> }> {
  const db = env.LB
  const report: SyncReport = { checked: rows.length, pushed: 0, renewed: 0, dropped: 0, failed: 0, limited: false }
  const targets = await targetsOf(env, rows.map((row) => row.discord_id), now)
  const writes: D1PreparedStatement[] = []
  // discord calls made, as pushes and renewals; each is up to three requests
  let spent = 0
  for (const row of rows) {
    const target = targets.get(row.discord_id)!
    if (row.tier === target.tier) {
      if (row.expires_at - RENEW_BEFORE_MS <= now && !report.limited && spent < pushes) {
        spent += 1
        const tokens = await tokensOf(env, row)
        const renewed = tokens ? await renewRow(env, row, tokens.refresh, now, api) : 'dropped'
        if (renewed === 'dropped') {
          report.dropped += 1
          writes.push(deleteRoleStatement(db, row.discord_id))
          continue
        }
        if (renewed !== 'failed') report.renewed += 1
      }
      writes.push(checkedStatement(db, row.discord_id, row.tier, now))
      continue
    }
    if (report.limited || spent >= pushes) continue
    spent += 1
    const outcome = await pushRow(env, row, target, now, api)
    if (outcome === 'ok') {
      report.pushed += 1
      writes.push(checkedStatement(db, row.discord_id, target.tier, now))
    } else if (outcome === 'dropped') {
      report.dropped += 1
      writes.push(deleteRoleStatement(db, row.discord_id))
    } else {
      if (outcome === 'limited') report.limited = true
      else report.failed += 1
      writes.push(retryStatement(db, row.discord_id, now))
    }
  }
  if (writes.length) await db.batch(writes)
  return { report, targets }
}

// a row's tokens, or null when they cannot be unsealed (SESSION_KEY changed)
async function tokensOf(env: SyncEnv, row: RoleRow): Promise<{ access: string; refresh: string } | null> {
  const [access, refresh] = await Promise.all([unseal(env.SESSION_KEY, SEAL, row.access_token), unseal(env.SESSION_KEY, SEAL, row.refresh_token)])
  return access == null || refresh == null ? null : { access, refresh }
}

// refreshes a row's tokens and stores the new pair immediately, because discord invalidates the replaced refresh
// token; 'dropped' when discord refuses it (the member removed the app)
async function renewRow(env: SyncEnv, row: RoleRow, refresh: string, now: number, api: DiscordApi):
  Promise<{ access: string; refresh: string } | 'dropped' | 'failed'> {
  const grant = await api.refresh(refresh, now).catch(() => null)
  if (grant === 'revoked') return 'dropped'
  if (!grant) return 'failed'
  await setTokensStatement(env.LB, row.discord_id, await sealGrant(env, grant)).run()
  return { access: grant.accessToken, refresh: grant.refreshToken }
}

// push one row: refresh an expiring access token first, or a refused one once, then send the role connection
async function pushRow(env: SyncEnv, row: RoleRow, target: Target, now: number, api: DiscordApi): Promise<'ok' | 'dropped' | 'limited' | 'failed'> {
  let tokens = await tokensOf(env, row)
  if (!tokens) return 'dropped'
  let refreshed = false
  if (row.expires_at - REFRESH_EARLY_MS <= now) {
    const renewed = await renewRow(env, row, tokens.refresh, now, api)
    if (typeof renewed === 'string') return renewed
    tokens = renewed
    refreshed = true
  }
  const connection = { platformName: PLATFORM, platformUsername: target.slug, metadata: { tier: String(target.tier) } }
  let pushed = await api.push(tokens.access, connection).catch(() => 'failed' as const)
  if (pushed === 'expired' && !refreshed) {
    const renewed = await renewRow(env, row, tokens.refresh, now, api)
    if (typeof renewed === 'string') return renewed
    pushed = await api.push(renewed.access, connection).catch(() => 'failed' as const)
  }
  return pushed === 'ok' || pushed === 'limited' ? pushed : 'failed'
}

async function sealGrant(env: Pick<ApiEnv, 'SESSION_KEY'>, grant: Grant) {
  const [accessToken, refreshToken] = await Promise.all([seal(env.SESSION_KEY, SEAL, grant.accessToken), seal(env.SESSION_KEY, SEAL, grant.refreshToken)])
  return { accessToken, refreshToken, expiresAt: grant.expiresAt }
}

// one sync pass: due rows, then (with `staleBefore`) rows last checked before it; reads nothing when discord is not
// configured
export async function syncRoles(env: SyncEnv & Pick<ApiEnv, 'DISCORD_CLIENT_ID' | 'DISCORD_CLIENT_SECRET' | 'DISCORD_BOT_TOKEN'>,
  now: number, { api, staleBefore = null, rows = SYNC_ROWS, pushes = SYNC_PUSHES }:
  { api?: DiscordApi; staleBefore?: number | null; rows?: number; pushes?: number } = {}): Promise<SyncReport> {
  if (!discordConfigured(env) && !api) return { checked: 0, pushed: 0, renewed: 0, dropped: 0, failed: 0, limited: false }
  const due = await roleRowsToSync(env.LB, rows, staleBefore)
  return (await syncRows(env, due, now, api ?? discordApi(env), pushes)).report
}

// the hourly pass over due rows and rows unchecked for an hour
export const hourlyRoleSync = (env: Parameters<typeof syncRoles>[0], now: number) => syncRoles(env, now, { staleBefore: now - HOUR_MS })

// GET /discord/roles/connect: the linked roles verification url, which redirects to discord's approval
async function startConnect(context: RouteContext): Promise<Response> {
  const { env, now } = context
  if (!discordConfigured(env) && !context.services.discord) throw new HttpError('not_found', "discord roles aren't set up")
  await rateLimit(env.SUBMIT_LIMIT, `discord:${clientIp(context.request)}`)
  const state = randomToken(32)
  // the connect stores no pkce verifier (client.ts): the state and the client secret authenticate the exchange
  await insertOAuthStateStatement(env.LB, { state_hash: await stateHash(state), provider: CONNECT_STATE, verifier: '',
    return_to: '/leaderboard', token_hash: null, expires_at: now + STATE_TTL_MS }, now).run()
  return redirect(apiOf(context).authorizeUrl({ state, redirectUri: callbackUri(env) }))
}

// the connect result the app reports: the tier's word, 'none' (tier 0), 'no_account' (the discord id is on no
// account), 'denied' or 'failed'
export type ConnectResult = (typeof TIERS)[number]['word'] | 'none' | 'no_account' | 'denied' | 'failed'

// GET /discord/roles/callback: stores the member's tokens, pushes their tier and redirects to the app with `discord=`
async function finishConnect(context: RouteContext): Promise<Response> {
  const { env, now, url } = context
  const back = (result: ConnectResult) => redirect(`${env.APP_ORIGIN}/leaderboard?discord=${result}`)
  const stateParam = url.searchParams.get('state')
  const state = stateParam ? await takeOAuthState(env.LB, await stateHash(stateParam), now) : null
  if (!state || state.provider !== CONNECT_STATE) return back('failed')
  const code = url.searchParams.get('code')
  const error = url.searchParams.get('error')
  // 'access_denied' means the member pressed cancel; any other error is discord refusing the request
  if (error) console.log('discord connect refused', error, url.searchParams.get('error_description') ?? '')
  if (error === 'access_denied') return back('denied')
  if (!code || error) return back('failed')
  const api = apiOf(context)
  const granted = await api.exchange({ code, redirectUri: callbackUri(env) }, now).catch(() => null)
  if (!granted) return back('failed')
  await upsertRoleStatement(env.LB, { discordId: granted.userId, ...await sealGrant(env, granted.grant) }, now).run()
  const { report, targets } = await syncRows(env, await roleRowsOf(env.LB, [granted.userId]), now, api, 1)
  if (report.pushed !== 1) return back('failed')
  const target = targets.get(granted.userId)!
  if (!target.accountId) return back('no_account')
  return back(TIERS.find((step) => step.tier === target.tier)?.word ?? 'none')
}

// PUT /admin/discord/metadata: registers the 'tier' record with discord, which needs DISCORD_BOT_TOKEN
async function putRoleMetadata(context: RouteContext): Promise<Response> {
  await authorize(context, 'roles.assign')
  if (!context.services.discord) {
    if (!discordConfigured(context.env)) throw new HttpError('bad_request', 'set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET first')
    if (!context.env.DISCORD_BOT_TOKEN) throw new HttpError('bad_request', 'set DISCORD_BOT_TOKEN first')
  }
  return json({ records: await apiOf(context).registerMetadata(METADATA) })
}

// GET /admin/discord: connected members by the last accepted tier ('unsent' before the first push) and the due count
async function getRoleStatus(context: RouteContext): Promise<Response> {
  await authorize(context, 'roles.assign')
  return json({ configured: discordConfigured(context.env), botToken: !!context.env.DISCORD_BOT_TOKEN, ...await roleCounts(context.env.LB) })
}

// POST /admin/discord/sync { all?: true }: runs a pass; `all` rechecks every row up to the pass size
async function postRoleSync(context: RouteContext): Promise<Response> {
  await authorize(context, 'roles.assign')
  const body = await context.request.json().catch(() => ({})) as { all?: unknown }
  return json(await syncRoles(context.env, context.now, { api: context.services.discord, staleBefore: body.all === true ? context.now + 1 : null }))
}

export const routes: Route[] = [
  ['GET', '/discord/roles/connect', startConnect],
  ['GET', '/discord/roles/callback', finishConnect],
  ['GET', '/admin/discord', getRoleStatus],
  ['PUT', '/admin/discord/metadata', putRoleMetadata],
  ['POST', '/admin/discord/sync', postRoleSync],
]
