/*
  Author: Runor Ewhro
  description: uid claims by fresh card: signed in, a claim links the uid to the account; signed out, it goes to the
               browser's claim session. the newest fresh card takes the uid from other sessions and accounts, and
               those accounts are notified.
*/

import { limits } from '../env.ts'
import { auditStatement, type AuditAction } from '../db/audit.ts'
import { HttpError } from '../http/envelope.ts'
import { newSessionToken, type SessionActor } from './cookies.ts'
import { linkOf, linkUidStatement, unlinkUidStatement } from '../db/accounts.ts'
import { notifyStatement } from '../db/notifications.ts'
import { dueOfAccountStatement } from '../db/discordRoles.ts'
import {
  deleteHoldStatement, deleteSessionHoldsStatement, holdsOf, insertClaimSessionStatement, insertClaimStatement, liveHolder,
  revokeSessionStatement, upsertHoldStatement, upsertPlayerStatement, type HoldRow,
} from '../db/identity.ts'
import type { RouteContext } from '../http/router.ts'

export interface ClaimResult {
  // the claim session token to write to the cookie, set when the request started one
  token: string | null
  tokenHash: string
  expiresAt: number
}

// assign the uid from a fresh card to the session: linked to its account, or added to its claim session
export async function claimUid(context: Pick<RouteContext, 'env' | 'now'>, session: SessionActor | null,
  claim: { uid: string; cardId: string; name: string | null; drawnAt: number }): Promise<ClaimResult> {
  const { env, now } = context
  const db = env.LB
  const [holder, link] = await Promise.all([liveHolder(db, claim.uid, now), linkOf(db, claim.uid)])
  const accountId = session?.accountId ?? null
  const audit = (action: AuditAction, data: Record<string, unknown>) => auditStatement(db, { actorKind: 'uid', actorId: claim.uid,
    action, subjectKind: 'player', subjectId: claim.uid, data: { cardId: claim.cardId, ...data } }, now)
  const statements: D1PreparedStatement[] = [upsertPlayerStatement(db, { uid: claim.uid, name: claim.name, nameAt: claim.drawnAt }, now)]
  const kept = (result: ClaimResult) => db.batch(statements).then(() => result)

  // the uid is already assigned to this session
  if (session && (accountId ? link?.account_id === accountId : holder?.token_hash === session.tokenHash)) {
    return kept({ token: null, tokenHash: session.tokenHash, expiresAt: session.expiresAt })
  }
  const { id: claimId, statement } = insertClaimStatement(db, claim, now)
  statements.push(statement)
  // remove the uid from its claim session, and end that session when it has no uids left
  if (holder) statements.push(...await releaseStatements(context, holder, claim.uid))
  // moving the uid off another account notifies that account
  if (link && link.account_id !== accountId) {
    statements.push(notifyStatement(db, { accountId: link.account_id, kind: 'uid_moved', subjectId: claim.uid, data: { uid: claim.uid } }, now),
      dueOfAccountStatement(db, link.account_id))
  }

  if (accountId) {
    statements.push(linkUidStatement(db, { uid: claim.uid, accountId, claimId }, now), audit('uid.link', { from: link?.account_id ?? null }),
      dueOfAccountStatement(db, accountId))
    return kept({ token: null, tokenHash: session!.tokenHash, expiresAt: session!.expiresAt })
  }
  // signed out: unlink the uid from its account, because this browser's card proof is newer
  if (link) statements.push(unlinkUidStatement(db, claim.uid), audit('uid.unlink', { from: link.account_id, taken: true }))
  let result: ClaimResult
  if (session) {
    result = { token: null, tokenHash: session.tokenHash, expiresAt: session.expiresAt }
  } else {
    const made = await newSessionToken(env.SESSION_KEY)
    result = { token: made.token, tokenHash: made.tokenHash, expiresAt: now + limits(env).sessionTtlMs }
    statements.push(insertClaimSessionStatement(db, { tokenHash: made.tokenHash, claimId, now, expiresAt: result.expiresAt }))
  }
  statements.push(upsertHoldStatement(db, { uid: claim.uid, tokenHash: result.tokenHash, claimId, now }),
    audit('uid.claim', { taken: holder != null }))
  return kept(result)
}

// removes one uid from a claim session and ends the session when no uids remain
export async function releaseStatements(context: Pick<RouteContext, 'env' | 'now'>, hold: Pick<HoldRow, 'token_hash'>,
  uid: string): Promise<D1PreparedStatement[]> {
  const db = context.env.LB
  const rest = (await holdsOf(db, hold.token_hash)).filter((other) => other.uid !== uid)
  return [
    deleteHoldStatement(db, uid),
    ...(rest.length ? [] : [revokeSessionStatement(db, hold.token_hash, context.now)]),
    auditStatement(db, { actorKind: 'system', actorId: null, action: 'uid.release', subjectKind: 'player', subjectId: uid }, context.now),
  ]
}

// sign-out ends the session and releases its claimed uids
export const endSessionStatements = (context: Pick<RouteContext, 'env' | 'now'>, tokenHash: string) =>
  [deleteSessionHoldsStatement(context.env.LB, tokenHash), revokeSessionStatement(context.env.LB, tokenHash, context.now)]

export function requireFresh(fresh: boolean): void {
  if (!fresh) {
    throw new HttpError('not_fresh', 'this card is over 15 minutes old')
  }
}
