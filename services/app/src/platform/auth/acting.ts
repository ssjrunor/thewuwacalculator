/*
  Author: Runor Ewhro
  description: acting sessions: a curator using another account or uid through its owner's routes, except sign-in and
               uid claims.
*/

// POST /staff/act names the target and returns a short sealed address under /admin; the app opens it as a page, where
// cloudflare access requires the curator's sign-in (skipped in dev) the acting session has its own cookie, lasts an
// hour, requires the curator's live session and acting role, and is limited to accounts ranked below the curator;
// audit entries name the curator (platform/shared/requestScope.ts)

import { auditStatement } from '../db/audit.ts'
import { HttpError, json } from '../http/envelope.ts'
import { ACT_COOKIE, clearedActCookie, type SessionActor } from './cookies.ts'
import { type ActingRow, actingRowOf, revokeSessionStatement } from '../db/identity.ts'
import type { RouteContext } from '../http/router.ts'
import { cookieHash } from './sessions.ts'

// the subject a curator acts as: an account, or a uid on no account
export interface Target { accountId: string | null; uid: string | null }

export const subjectOf = (target: { accountId: string | null; uid: string | null }) => target.accountId
  ? { subjectKind: 'account' as const, subjectId: target.accountId }
  : { subjectKind: 'player' as const, subjectId: target.uid! }

// the statements that end an acting session: revoked, with an audit entry naming the curator
const endActingStatements = (db: D1Database, row: Pick<ActingRow, 'token_hash' | 'acted_by' | 'account_id' | 'uid'>, now: number) => [
  revokeSessionStatement(db, row.token_hash, now),
  auditStatement(db, { actorKind: 'account', actorId: row.acted_by, action: 'account.act_end', ...subjectOf({ accountId: row.account_id, uid: row.uid }) }, now),
]

// POST /auth/act/end: ends this browser's acting session; the curator's own session continues
export async function endActing(context: RouteContext): Promise<Response> {
  const { env, now } = context
  const tokenHash = await cookieHash(context, ACT_COOKIE)
  const row = tokenHash ? await actingRowOf(env.DB, tokenHash) : null
  if (row) await env.DB.batch(endActingStatements(env.DB, row, now))
  return json({ ok: true }, { headers: { 'set-cookie': clearedActCookie() } })
}

// refuse sign-in and uid claims while acting, which would link the curator's logins or cards to the target
export function refuseWhileActing(session: Pick<SessionActor, 'actedBy'> | null): void {
  if (session?.actedBy) throw new HttpError('bad_request', 'stop acting first')
}
