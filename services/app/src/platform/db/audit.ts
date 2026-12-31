/*
  Author: Runor Ewhro
  description: writes the append-only audit_log and defines its action names; each entry is in the same d1 batch as
               the change it records.
*/

import { uuidv7 } from '../shared/ids.ts'
import { requestScope } from '../shared/requestScope.ts'

type ActorKind = 'uid' | 'account' | 'admin' | 'system'

// the kinds of subject an entry can have
export type SubjectKind = 'build' | 'card' | 'player' | 'account' | 'report' | 'ruleset' | 'sanction' | 'media' | 'document' | 'score'
  | 'seed' | 'transfer' | 'service' | 'ai_task'

// every logged action as `subject.verb`
export type AuditAction =
  | 'build.submit' | 'build.delete' | 'build.hide' | 'build.restore' | 'build.rescore' | 'build.edit'
  | 'build.verify' | 'build.unverify'
  | 'transfer.load'
  | 'ai.mode'
  | 'service.announce' | 'service.start' | 'service.update' | 'service.end' | 'service.freeze' | 'service.unfreeze' | 'service.restore'
  | 'build.hide_own' | 'build.show_own'
  | 'card.admin_submit' | 'card.reread' | 'card.uid_set' | 'card.uid_filled' | 'card.block' | 'card.reject' | 'card.dead_letter' | 'card.retention_erase'
  | 'player.hide_uid' | 'player.anonymous'
  // action names of stored entries only (setup uids)
  | 'player.setup' | 'player.setup_end'
  | 'uid.claim' | 'uid.release' | 'uid.link' | 'uid.unlink'
  | 'account.create' | 'account.sign_in' | 'account.login_add' | 'account.login_remove' | 'account.delete' | 'account.role_grant' | 'account.role_revoke'
  // a curator started or ended acting as the account or uid
  | 'account.act' | 'account.act_end'
  // action names of stored entries only (single-role accounts)
  | 'account.role' | 'account.angel'
  | 'report.create' | 'report.assign' | 'report.note' | 'report.resolved' | 'report.dismissed'
  | 'sanction.issue' | 'sanction.lift' | 'appeal.write' | 'appeal.decide'
  | 'document.write' | 'document.clear' | 'document.reviewed'
  | 'media.upload' | 'media.delete' | 'media.approved' | 'media.rejected'
  | 'preset.write' | 'preset.delete'
  | 'ruleset.publish' | 'ruleset.rescore' | 'ruleset.activate' | 'ruleset.rollout' | 'ruleset.rollout_cancel' | 'ruleset.check'
  | 'score.dead_letter' | 'score.resume' | 'score.restart' | 'score.abandoned'
  | 'seed.create' | 'seed.purge'

export interface Actor {
  actorKind: ActorKind
  actorId: string | null
}

export interface AuditEntry extends Actor {
  action: AuditAction
  subjectKind: SubjectKind
  subjectId: string
  data?: unknown
}

// an entry written by an acting curator has the target as its actor and the curator as actedBy in its data
function withActing(data: unknown): unknown {
  const { actedBy } = requestScope()
  if (!actedBy) return data
  if (data === undefined) return { actedBy }
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? { ...data, actedBy } : { value: data, actedBy }
}

export function auditStatement(db: D1Database, entry: AuditEntry, now: number = Date.now()): D1PreparedStatement {
  const data = withActing(entry.data)
  return db.prepare(`INSERT INTO audit_log (id, at, actor_kind, actor_id, action, subject_kind, subject_id, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(uuidv7(now), now, entry.actorKind, entry.actorId, entry.action,
    entry.subjectKind, entry.subjectId, data === undefined ? null : JSON.stringify(data))
}

export interface AuditRow {
  id: string
  at: number
  actor_kind: ActorKind
  actor_id: string | null
  action: AuditAction
  subject_kind: SubjectKind
  subject_id: string
  data: string | null
}

// a subject's history, newest first
export async function historyOf(db: D1Database, subjectKind: SubjectKind, subjectId: string, limit: number): Promise<AuditRow[]> {
  const { results } = await db.prepare(`SELECT * FROM audit_log WHERE subject_kind = ? AND subject_id = ? ORDER BY at DESC, id DESC LIMIT ?`)
    .bind(subjectKind, subjectId, limit).all<AuditRow>()
  return results
}

// an actor's actions, newest first
export async function actionsBy(db: D1Database, actor: Actor, limit: number): Promise<AuditRow[]> {
  const { results } = await db.prepare(`SELECT * FROM audit_log WHERE actor_kind = ? AND actor_id IS ? ORDER BY at DESC, id DESC LIMIT ?`)
    .bind(actor.actorKind, actor.actorId, limit).all<AuditRow>()
  return results
}
