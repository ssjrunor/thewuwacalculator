/*
  Author: Runor Ewhro
  description: account routes: releasing a uid, sign-out, the session's details, and per-uid privacy settings. a
               feature adds its own way to prove a uid (the leaderboard's fresh card,
               leaderboard/features/people/claim.ts).
*/

import type { AccountSummary, MeResponse, PlayerPatchRequest, UidRequest } from '@app/contract/api'
import { auditStatement } from '../../db/audit.ts'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { clearedSessionCookie, type SessionActor } from '../../auth/cookies.ts'
import { getAccount, loginsOf, rolesOf } from '../../db/accounts.ts'
import { hasDriveGrant } from '../google/accountDrive.ts'
import { unreadCount } from '../../db/notifications.ts'
import { stoppedBy } from '../../db/sanctions.ts'
import { trustOf } from '../../auth/writers.ts'
import { liveHolder, sessionUids, setAnonymousStatement, setHideUidStatement } from '../../db/identity.ts'
import { accountSlug } from './people.ts'
import { featureUnread, uidChanged } from '../extensions.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { endSessionStatements, releaseStatements } from '../../auth/claims.ts'
import { optionalSession, requireOwnUid, requireSession } from '../../auth/sessions.ts'
import { endActing } from '../../auth/acting.ts'

// sign-out releases the session's claimed uids; while acting, it ends only the acting session
export async function logout(context: RouteContext): Promise<Response> {
  const session = await optionalSession(context)
  if (session?.actedBy) return endActing(context)
  if (session) await context.env.DB.batch(endSessionStatements(context, session.tokenHash))
  return json({ ok: true }, { headers: { 'set-cookie': clearedSessionCookie() } })
}

// the signed-in account summary shown to its owner
async function accountSummary(db: D1Database, accountId: string, now = Date.now()): Promise<AccountSummary | null> {
  const [account, roles, logins, notifications, trust, stop, acted, drive] = await Promise.all([getAccount(db, accountId), rolesOf(db, accountId),
    loginsOf(db, accountId), unreadCount(db, accountId), trustOf(db, accountId, now), stoppedBy(db, 'account', accountId, now),
    actedOn(db, accountId), hasDriveGrant(db, accountId)])
  if (!account) return null
  const counts = await featureUnread(db, { id: account.id, createdAt: account.created_at, feedSeenAt: account.feed_seen_at })
  const suspension = stop ? { sanctionId: stop.id, kind: stop.kind as 'suspend' | 'ban', reason: stop.reason, expiresAt: stop.expires_at } : null
  return { id: account.id, slug: await accountSlug(db, account.id, now), roles, unread: { feed: 0, ...counts, notifications }, trust, suspension, actedOn: acted, drive,
    logins: logins.map((login) => ({ provider: login.provider, createdAt: login.created_at, lastUsedAt: login.last_used_at })) }
}

// how often curators acted as the account, and the last time; null when never
async function actedOn(db: D1Database, accountId: string): Promise<AccountSummary['actedOn']> {
  const row = await db.prepare(`SELECT COUNT(*) AS count, MAX(at) AS last_at FROM audit_log
    WHERE subject_kind = 'account' AND subject_id = ? AND action = 'account.act'`).bind(accountId).first<{ count: number; last_at: number | null }>()
  return row?.count ? { count: row.count, lastAt: row.last_at! } : null
}

export async function meFor(db: D1Database, session: Pick<SessionActor, 'tokenHash' | 'accountId' | 'expiresAt' | 'actedBy'>, now = Date.now()): Promise<MeResponse> {
  const [uids, account] = await Promise.all([sessionUids(db, session, now), session.accountId ? accountSummary(db, session.accountId, now) : null])
  return { expiresAt: session.expiresAt, account, ...(session.actedBy ? { acting: { by: session.actedBy, expiresAt: session.expiresAt } } : {}),
    uids: uids.map((row) => ({ uid: row.uid, name: row.last_name, linked: row.linked === 1, hideUid: row.hide_uid === 1,
      anonymous: row.anonymous === 1 })) }
}

// GET /me: a suspended account's session returns the account with its suspension and no actionable uids
export async function me(context: RouteContext): Promise<Response> {
  const session = await optionalSession(context, { stopped: true })
  if (!session) throw new HttpError('unauthorized', 'sign in or claim a UID first')
  if (session.stopped && session.accountId) {
    const body: MeResponse = { expiresAt: session.expiresAt, uids: [], account: await accountSummary(context.env.DB, session.accountId, context.now) }
    return json(body)
  }
  return json(await meFor(context.env.DB, session, context.now))
}

function uidFrom(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{9}$/.test(value)) throw new HttpError('bad_request', 'a UID has 9 digits')
  return value
}

// POST /auth/release { uid }: releases a uid claimed by this browser, ending the claim session after the last one;
// linked uids are removed with DELETE /account/uids/:uid
async function releaseUid(context: RouteContext): Promise<Response> {
  const session = await requireSession(context)
  const uid = uidFrom((await readJsonBody<UidRequest>(context.request)).uid)
  const holder = await liveHolder(context.env.DB, uid, context.now)
  if (holder?.token_hash !== session.tokenHash) throw new HttpError('not_found', "this browser doesn't hold that UID anymore")
  await context.env.DB.batch(await releaseStatements(context, holder, uid))
  const after = await optionalSession(context)
  if (!after) return json({ ok: true }, { headers: { 'set-cookie': clearedSessionCookie() } })
  return json(await meFor(context.env.DB, after, context.now))
}

// PATCH /players/me/uids/:uid { hideUid?, anonymous? }
async function patchPlayer(context: RouteContext): Promise<Response> {
  const uid = uidFrom(context.params.uid)
  const session = await requireOwnUid(context, uid)
  const body = await readJsonBody<PlayerPatchRequest>(context.request)
  const { hideUid, anonymous } = body
  if ((hideUid !== undefined && typeof hideUid !== 'boolean') || (anonymous !== undefined && typeof anonymous !== 'boolean')
    || (hideUid === undefined && anonymous === undefined)) {
    throw new HttpError('bad_request', 'those privacy settings look off')
  }
  const db = context.env.DB
  const actor = { actorKind: 'uid' as const, actorId: uid, subjectKind: 'player' as const, subjectId: uid }
  await db.batch([
    ...(hideUid === undefined ? [] : [setHideUidStatement(db, uid, hideUid),
      auditStatement(db, { ...actor, action: 'player.hide_uid', data: { hideUid } }, context.now)]),
    ...(anonymous === undefined ? [] : [setAnonymousStatement(db, uid, anonymous),
      auditStatement(db, { ...actor, action: 'player.anonymous', data: { anonymous } }, context.now)]),
  ])
  await uidChanged(context.env, uid)
  return json(await meFor(db, session, context.now))
}

export const routes: Route[] = [
  ['POST', '/auth/logout', logout],
  ['POST', '/auth/act/end', endActing],
  ['POST', '/auth/release', releaseUid],
  ['GET', '/me', me],
  ['PATCH', '/players/me/uids/:uid', patchPlayer],
]
