/*
  Author: Runor Ewhro
  description: issues and lifts sanctions on a uid or an account (platform/db/sanctions.ts) and notifies the account. a uid ban
               removes its builds from every board, and lifting it restores them from stored scores.
*/

import type { Sanction, SanctionRequest } from '@app/contract/api'
import type { SubjectKind } from '../../db/audit.ts'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { getAccount, linkOf, rolesOf } from '../../db/accounts.ts'
import { notifyStatement } from '../../db/notifications.ts'
import { bumpPlayerStatement, getPlayer } from '../../db/identity.ts'
import { getSanction, insertSanctionStatement, liftSanctionStatement, type SanctionKind, type SanctionRow } from '../../db/sanctions.ts'
import { checkCited, uidChanged } from '../extensions.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { authorize, outranks, staffAudit as audit, staffName } from '../../auth/staff.ts'
import { DAY_MS } from '../../shared/time.ts'

export const sanction = (row: SanctionRow): Sanction => ({
  id: row.id, subjectKind: row.subject_kind, subjectId: row.subject_id, kind: row.kind, reason: row.reason, reportId: row.report_id,
  issuedBy: row.issued_by, createdAt: row.created_at, expiresAt: row.expires_at, liftedAt: row.lifted_at, liftedBy: row.lifted_by,
})

const SANCTION_KINDS: readonly SanctionKind[] = ['warn', 'mute', 'suspend', 'ban']

const auditSubject = (kind: 'uid' | 'account'): SubjectKind => kind === 'uid' ? 'player' : 'account'

// whether a sanction changes a uid's listing: true for a uid ban, on issue and on lift
export const movesBoards = (row: Pick<SanctionRow, 'kind' | 'subject_kind'>) => row.kind === 'ban' && row.subject_kind === 'uid'

// statements for lifting a sanction: the lift, plus a players.ver bump for a uid ban. after the batch,
// uidChanged updates the uid's boards, where a uid with another ban stays unlisted
export async function liftStatements(db: D1Database, row: SanctionRow, by: string, now: number): Promise<D1PreparedStatement[]> {
  return [liftSanctionStatement(db, row.id, by, now), ...(movesBoards(row) ? [bumpPlayerStatement(db, row.subject_id)] : [])]
}

// POST /admin/sanctions
async function issueSanction(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'sanctions.issue')
  const db = context.env.DB
  const body = await readJsonBody<SanctionRequest>(context.request)
  if (body.subjectKind !== 'uid' && body.subjectKind !== 'account') throw new HttpError('bad_request', 'subjectKind is uid or account')
  if (typeof body.subjectId !== 'string') throw new HttpError('bad_request', 'send the subjectId')
  if (!SANCTION_KINDS.includes(body.kind as SanctionKind)) throw new HttpError('bad_request', 'kind is warn, mute, suspend or ban')
  if (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) throw new HttpError('bad_request', 'a reason is 1 to 500 characters')
  const kind = body.kind as SanctionKind
  // a whole number of days, or null when days is missing or not a whole number
  const days = Number.isInteger(body.days) ? body.days as number : null
  if (kind === 'suspend' && !(days != null && days >= 1 && days <= 3650)) {
    throw new HttpError('bad_request', 'a suspension lasts 1 to 3650 days')
  }
  if (kind === 'mute' && body.days != null && !(days != null && days >= 1 && days <= 3650)) {
    throw new HttpError('bad_request', 'a mute lasts 1 to 3650 days, or until lifted')
  }
  if ((kind === 'warn' || kind === 'ban') && body.days != null) throw new HttpError('bad_request', `a ${kind === 'warn' ? 'warning' : 'ban'} has no length`)
  // a report id that is not text names no report, which checkCited refuses
  const reportId = body.reportId == null ? null : String(body.reportId)
  if (reportId != null) await checkCited(db, reportId)
  if (body.subjectKind === 'uid' && !await getPlayer(db, body.subjectId)) throw new HttpError('not_found', 'no such uid')
  if (body.subjectKind === 'account') {
    const account = await getAccount(db, body.subjectId)
    if (!account) throw new HttpError('not_found', 'no such account')
    // an account with roles is sanctioned only by someone ranked above its top role
    if (!outranks(who, await rolesOf(db, account.id))) throw new HttpError('forbidden', 'that account is ranked at or above you')
  }
  const expiresAt = (kind === 'suspend' || kind === 'mute') && days != null ? context.now + days * DAY_MS : null
  const made = insertSanctionStatement(db, { subjectKind: body.subjectKind, subjectId: body.subjectId, kind, reason: body.reason.trim(),
    reportId, issuedBy: staffName(who), expiresAt }, context.now)
  // notify the sanctioned account, or the account a sanctioned uid is linked to, with the reason and end time
  const told = body.subjectKind === 'account' ? body.subjectId : (await linkOf(db, body.subjectId))?.account_id
  await db.batch([made.statement,
    ...(told ? [notifyStatement(db, { accountId: told, kind: 'sanction', subjectId: made.id,
      data: { kind, reason: body.reason.trim(), expiresAt, uid: body.subjectKind === 'uid' ? body.subjectId : null } }, context.now)] : []),
    ...(kind === 'ban' && body.subjectKind === 'uid' ? [bumpPlayerStatement(db, body.subjectId)] : []),
    audit(context, who, { action: 'sanction.issue', subjectKind: auditSubject(body.subjectKind), subjectId: body.subjectId,
      data: { sanctionId: made.id, kind, days: body.days ?? null, reportId: body.reportId ?? null } })])
  // remove a banned uid from every board; D1's listed views exclude it elsewhere
  if (kind === 'ban' && body.subjectKind === 'uid') await uidChanged(context.env, body.subjectId)
  return json(sanction((await getSanction(db, made.id))!), { status: 201 })
}

// POST /admin/sanctions/:id/lift: lifting a uid ban restores its builds to their boards from stored scores
async function liftSanction(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'sanctions.issue')
  const db = context.env.DB
  const row = await getSanction(db, context.params.id)
  if (!row) throw new HttpError('not_found', "couldn't find that sanction")
  if (row.lifted_at != null) throw new HttpError('bad_request', "this sanction's already lifted")
  await db.batch([...await liftStatements(db, row, staffName(who), context.now),
    audit(context, who, { action: 'sanction.lift', subjectKind: auditSubject(row.subject_kind), subjectId: row.subject_id,
      data: { sanctionId: row.id } })])
  if (movesBoards(row)) await uidChanged(context.env, row.subject_id)
  return json(sanction((await getSanction(db, row.id))!))
}

export const routes: Route[] = [
  ['POST', '/admin/sanctions', issueSanction],
  ['POST', '/admin/sanctions/:id/lift', liftSanction],
]
