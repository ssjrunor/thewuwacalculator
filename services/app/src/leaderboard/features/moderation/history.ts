/*
  Author: Runor Ewhro
  description: GET /admin/history/:kind/:id: a subject's history from the audit log, its board or its registry shard,
               with its sanctions and reports; a player's or account's includes its own actions.
*/

import type { HistoryEvent, HistoryResponse } from '@lb/contract/api'
import { actionsBy, type AuditRow, historyOf, type SubjectKind } from '../../../platform/db/audit.ts'
import { HttpError, json } from '../../../platform/http/envelope.ts'
import { reportsAbout } from '../../db/moderation.ts'
import { sanctionsOf } from '../../../platform/db/sanctions.ts'
import { parseBuildId } from '../../../platform/shared/ids.ts'
import { boardOf, submissionRef } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { authorize } from '../../../platform/auth/staff.ts'
import { sanction } from '../../../platform/features/moderation/sanctions.ts'
import { staffReport } from './reports.ts'

export const historyEvent = (row: AuditRow): HistoryEvent => ({
  id: row.id, at: row.at, actorKind: row.actor_kind, actorId: row.actor_id, action: row.action, data: row.data ? JSON.parse(row.data) : null,
})

const HISTORY_SUBJECTS: readonly SubjectKind[] = ['build', 'card', 'player', 'account', 'report', 'ruleset', 'sanction', 'media', 'document', 'score']

// GET /admin/history/:kind/:id: a subject's history (and, for a player or an account, its own actions), with its
// sanctions and the reports about it
async function subjectHistory(context: RouteContext): Promise<Response> {
  await authorize(context, 'history.read')
  const db = context.env.DB
  const kind = context.params.kind as SubjectKind
  const id = context.params.id
  if (!HISTORY_SUBJECTS.includes(kind)) throw new HttpError('bad_request', 'no such kind of subject')
  const actor = kind === 'player' ? { actorKind: 'uid' as const, actorId: id } : kind === 'account' ? { actorKind: 'account' as const, actorId: id } : null
  const [about, by, sanctions, reports, held] = await Promise.all([
    historyOf(db, kind, id, 200),
    actor ? actionsBy(db, actor, 200) : [],
    kind === 'player' ? sanctionsOf(db, 'uid', id) : kind === 'account' ? sanctionsOf(db, 'account', id) : [],
    kind === 'build' ? reportsAbout(db, { buildId: id }) : kind === 'player' ? reportsAbout(db, { uid: id }) : [],
    heldHistory(context, kind, id),
  ])
  const events = [...new Map([...about, ...by, ...held].map((row) => [row.id, row])).values()].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  const body: HistoryResponse = { subjectKind: kind, subjectId: id, events: events.map(historyEvent), sanctions: sanctions.map(sanction),
    reports: reports.map(staffReport) }
  return json(body)
}

// a build's events from its board, or a card's from its registry shard, as audit rows
async function heldHistory(context: RouteContext, kind: SubjectKind, id: string): Promise<AuditRow[]> {
  const asRow = (prefix: string) => (event: { at: number; kind: string; actor: string | null; data: string | null }, i: number): AuditRow => {
    const [actorKind, ...rest] = (event.actor ?? 'system').split(':')
    return { id: `${prefix}:${i}`, at: event.at, actor_kind: (rest.length ? actorKind : 'system') as AuditRow['actor_kind'],
      actor_id: rest.length ? rest.join(':') : null, action: event.kind as AuditRow['action'], subject_kind: kind, subject_id: id, data: event.data }
  }
  if (kind === 'build') {
    const key = parseBuildId(id)
    return key ? (await boardOf(context.env, key.resonator).events(key.resonator, key.local)).map(asRow(`board:${id}`)) : []
  }
  if (kind === 'card') {
    const ref = submissionRef(context.env, id)
    return ref ? (await ref.stub.history(ref.shard, ref.no)).events.map(asRow(`card:${id}`)) : []
  }
  return []
}

export const routes: Route[] = [
  ['GET', '/admin/history/:kind/:id', subjectHistory],
]
