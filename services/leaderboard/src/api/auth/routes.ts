/*
  Author: Runor Ewhro
  description: routes for uid claims (fresh card login), releasing a claimed
               uid, logout, session details (the signed-in account and the uids
               the session acts for), and per-uid settings: hidden and
               anonymous.
*/

import type { AccountSummary, CardLoginRequest, MeResponse, PlayerPatchRequest, UidRequest } from '@lb/contract/api'
import { auditStatement } from '../../lib/audit.ts'
import { HttpError, clientIp, json, readJsonBody } from '../../lib/http.ts'
import { clearedSessionCookie, sessionCookie, SESSION_COOKIE_MAX_AGE_S, type SessionActor } from '../../lib/session.ts'
import { requireTurnstile } from '../../lib/turnstile.ts'
import { getAccount, loginsOf, rolesOf } from '../../db/accounts.ts'
import { unreadCount } from '../../db/notifications.ts'
import { freshInFeed } from '../../db/social.ts'
import { stoppedBy } from '../../db/sanctions.ts'
import { trustOf } from './writers.ts'
import { liveHolder, sessionUids, setAnonymousStatement, setHideUidStatement } from '../../db/identity.ts'
import { browserReader } from '../read/dispatch.ts'
import { ingestCard } from '../read/ingest.ts'
import { syncPlayerBoards } from '../players.ts'
import { rateLimit, takeCard } from '../cards/routes.ts'
import type { RouteContext } from '../router.ts'
import { claimUid, endSessionStatements, releaseStatements } from './claims.ts'
import { optionalSession, requireOwnUid, requireSession } from './sessions.ts'

export async function cardLogin(context: RouteContext): Promise<Response> {
  const { request, env, now } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `login:${ip}`)
  const body = await readJsonBody<Partial<CardLoginRequest>>(request)
  await requireTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, ip)
  // only a fresh card claims because only the uid's owner can draw one; stale cards are refused before storage
  const { card } = await takeCard(context, body.input, { mustBeFresh: true })
  if (card.status === 'blocked') throw new HttpError('blocked', 'this card is blocked')
  // the claim reads the card inline because the uid is required before it can be held
  const reader = context.services.reader ?? browserReader(env.BROWSER, env.READER_URL, env.READ_MODE)
  const outcome = await ingestCard(env, card.id, { reader, freshLogin: true, now })
    .finally(() => reader.release?.())
  if (outcome.kind === 'skipped') throw new HttpError('internal', "couldn't read the card just now")
  if (outcome.kind === 'rejected' && outcome.reason === 'suspended') throw new HttpError('suspended', 'this UID is suspended')
  if (outcome.kind === 'rejected') {
    throw new HttpError(outcome.reason, outcome.reason === 'uid_unreadable' ? "couldn't read the UID"
      : "couldn't read enough of this card")
  }
  const uid = outcome.read.uid!
  const session = await optionalSession(context)
  const claimed = await claimUid(context, session, { uid, cardId: card.id, name: outcome.read.snapshot?.name ?? null,
    drawnAt: card.kuro_last_modified })
  const me = await meFor(env.LB, { tokenHash: claimed.tokenHash, accountId: session?.accountId ?? null, expiresAt: claimed.expiresAt }, now)
  return json(me, claimed.token ? { headers: { 'set-cookie': sessionCookie(claimed.token, SESSION_COOKIE_MAX_AGE_S) } } : {})
}

// signing out unclaims every uid the session held
export async function logout(context: RouteContext): Promise<Response> {
  const session = await optionalSession(context)
  if (session) await context.env.LB.batch(endSessionStatements(context, session.tokenHash))
  return json({ ok: true }, { headers: { 'set-cookie': clearedSessionCookie() } })
}

// the signed-in account summary shown to its owner
export async function accountSummary(db: D1Database, accountId: string, now = Date.now()): Promise<AccountSummary | null> {
  const [account, roles, logins, notifications, trust, stop] = await Promise.all([getAccount(db, accountId), rolesOf(db, accountId),
    loginsOf(db, accountId), unreadCount(db, accountId), trustOf(db, accountId, now), stoppedBy(db, 'account', accountId, now)])
  if (!account) return null
  // before the first feed read, uploads after the account's creation count as new
  const feed = await freshInFeed(db, accountId, account.feed_seen_at ?? account.created_at)
  const suspension = stop ? { sanctionId: stop.id, kind: stop.kind as 'suspend' | 'ban', reason: stop.reason, expiresAt: stop.expires_at } : null
  return { id: account.id, roles, unread: { notifications, feed }, trust, suspension,
    logins: logins.map((login) => ({ provider: login.provider, createdAt: login.created_at, lastUsedAt: login.last_used_at })) }
}

export async function meFor(db: D1Database, session: Pick<SessionActor, 'tokenHash' | 'accountId' | 'expiresAt'>, now = Date.now()): Promise<MeResponse> {
  const [uids, account] = await Promise.all([sessionUids(db, session, now), session.accountId ? accountSummary(db, session.accountId, now) : null])
  return { expiresAt: session.expiresAt, account,
    uids: uids.map((row) => ({ uid: row.uid, name: row.last_name, linked: row.linked === 1, hideUid: row.hide_uid === 1,
      anonymous: row.anonymous === 1 })) }
}

// GET /me: a suspended account's session returns the account with its suspension and no actionable uids
export async function me(context: RouteContext): Promise<Response> {
  const session = await optionalSession(context, { stopped: true })
  if (!session) throw new HttpError('unauthorized', 'sign in or claim a UID first')
  if (session.stopped && session.accountId) {
    const body: MeResponse = { expiresAt: session.expiresAt, uids: [], account: await accountSummary(context.env.LB, session.accountId, context.now) }
    return json(body)
  }
  return json(await meFor(context.env.LB, session, context.now))
}

function uidFrom(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{9}$/.test(value)) throw new HttpError('bad_request', 'a UID has 9 digits')
  return value
}

// POST /auth/release { uid }: unclaims a uid this browser claimed and ends the claim session after the last one;
// linked uids are removed with DELETE /account/uids/:uid
export async function releaseUid(context: RouteContext): Promise<Response> {
  const session = await requireSession(context)
  const uid = uidFrom((await readJsonBody<Partial<UidRequest>>(context.request)).uid)
  const holder = await liveHolder(context.env.LB, uid, context.now)
  if (holder?.token_hash !== session.tokenHash) throw new HttpError('not_found', "this browser doesn't hold that UID anymore")
  await context.env.LB.batch(await releaseStatements(context, holder, uid))
  const after = await optionalSession(context)
  if (!after) return json({ ok: true }, { headers: { 'set-cookie': clearedSessionCookie() } })
  return json(await meFor(context.env.LB, after, context.now))
}

// PATCH /players/me/uids/:uid { hideUid?, anonymous? }
export async function patchPlayer(context: RouteContext): Promise<Response> {
  const uid = uidFrom(context.params.uid)
  const session = await requireOwnUid(context, uid)
  const body = await readJsonBody<Partial<PlayerPatchRequest>>(context.request)
  const { hideUid, anonymous } = body
  if ((hideUid !== undefined && typeof hideUid !== 'boolean') || (anonymous !== undefined && typeof anonymous !== 'boolean')
    || (hideUid === undefined && anonymous === undefined)) {
    throw new HttpError('bad_request', 'those privacy settings look off')
  }
  const db = context.env.LB
  const actor = { actorKind: 'uid' as const, actorId: uid, subjectKind: 'player' as const, subjectId: uid }
  await db.batch([
    ...(hideUid === undefined ? [] : [setHideUidStatement(db, uid, hideUid),
      auditStatement(db, { ...actor, action: 'player.hide_uid', data: { hideUid } }, context.now)]),
    ...(anonymous === undefined ? [] : [setAnonymousStatement(db, uid, anonymous),
      auditStatement(db, { ...actor, action: 'player.anonymous', data: { anonymous } }, context.now)]),
  ])
  await syncPlayerBoards(context.env, uid)
  return json(await meFor(db, session, context.now))
}
