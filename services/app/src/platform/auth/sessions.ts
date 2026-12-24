/*
  Author: Runor Ewhro
  description: resolves request cookies to live sessions, extends them on use, and checks for a signed-in account or a
               session with a given uid. a curator acting as someone (acting.ts) resolves to that account or uid.
*/

import { can, ROLES } from '@app/contract/permissions'
import { limits } from '../../env.ts'
import { HttpError } from '../http/envelope.ts'
import { requestScope } from '../shared/requestScope.ts'
import { ACT_COOKIE, readSessionCookie, SESSION_COOKIE, sessionTokenHash, type SessionActor } from './cookies.ts'
import { extendSessionStatement, findActingSession, findLiveSession, sessionUids } from '../db/identity.ts'
import type { RouteContext } from '../http/router.ts'

// extend a session in use to a full lifetime, at most once a day
const EXTEND_EVERY_MS = 86_400_000

type SessionContext = Pick<RouteContext, 'request' | 'env' | 'now'>

// the roles that may act as others
const ACTING_ROLES = ROLES.filter((role) => can([role], 'accounts.act'))

// the keyed hash of a session cookie's token, or null without one
export const cookieHash = async (context: SessionContext, name: string): Promise<string | null> => {
  const token = readSessionCookie(context.request, name)
  // query by the keyed token hash; the raw bearer token is read only from the request cookie
  return token && token.length <= 128 ? sessionTokenHash(context.env.SESSION_KEY, token) : null
}

// the curator's acting session, when the request has one with the curator's own live session; it is never extended,
// and its curator is recorded in the request's audit entries
async function actingSession(context: SessionContext, staffToken: string): Promise<SessionActor | null> {
  const tokenHash = await cookieHash(context, ACT_COOKIE)
  if (!tokenHash) return null
  const row = await findActingSession(context.env.DB, tokenHash, staffToken, ACTING_ROLES, context.now)
  if (!row) return null
  requestScope().actedBy = row.acted_by
  return { tokenHash, accountId: row.account_id, expiresAt: row.expires_at, stopped: false, actedBy: row.acted_by }
}

// returns the live session or null. a sanctioned account's session has no uids unless `stopped` is set (the sanctions
// and appeal routes), and an acting curator gets the acting session
export async function optionalSession(context: SessionContext, { stopped = false }: { stopped?: boolean } = {}): Promise<SessionActor | null> {
  const tokenHash = await cookieHash(context, SESSION_COOKIE)
  if (!tokenHash) return null
  const acting = await actingSession(context, tokenHash)
  if (acting) return acting
  const row = await findLiveSession(context.env.DB, tokenHash, context.now)
  if (!row || (row.stopped && !stopped)) return null
  let expiresAt = row.expires_at
  const ttl = limits(context.env)
  const full = context.now + (row.account_id ? ttl.accountSessionTtlMs : ttl.sessionTtlMs)
  if (full - expiresAt >= EXTEND_EVERY_MS && !requestScope().readOnly) {
    await extendSessionStatement(context.env.DB, tokenHash, full).run()
    expiresAt = full
  }
  return { tokenHash, accountId: row.account_id, expiresAt, stopped: row.stopped === 1 }
}

// the request's session, signed in or claim, or a 401
export async function requireSession(context: SessionContext): Promise<SessionActor> {
  const session = await optionalSession(context)
  if (!session) throw new HttpError('unauthorized', 'sign in or claim a UID first')
  return session
}

// a session with this uid, or a 401 (no session) or 404 (uid not in the session)
export async function requireOwnUid(context: SessionContext, uid: string): Promise<SessionActor> {
  const session = await requireSession(context)
  if (!(await sessionUids(context.env.DB, session, context.now)).some((row) => row.uid === uid)) {
    throw new HttpError('not_found', "nice try, that UID isn't yours")
  }
  return session
}

// the session's signed-in account, or a 401
export async function requireAccount(context: SessionContext, { stopped = false }: { stopped?: boolean } = {}): Promise<SessionActor & { accountId: string }> {
  const session = await optionalSession(context, { stopped })
  if (!session?.accountId) throw new HttpError('unauthorized', 'sign in first')
  return session as SessionActor & { accountId: string }
}

// a signed-in account with this uid linked, required for writing its builds' notes and looks
export async function requireLinkedUid(context: SessionContext, uid: string): Promise<SessionActor & { accountId: string }> {
  const session = await requireAccount(context)
  if (!(await sessionUids(context.env.DB, session, context.now)).some((row) => row.uid === uid)) {
    throw new HttpError('not_found', "that UID isn't on your account")
  }
  return session
}
