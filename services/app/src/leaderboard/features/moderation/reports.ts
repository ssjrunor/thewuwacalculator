/*
  Author: Runor Ewhro
  description: build and submission reports: anyone can file one (turnstile and a per-ip limit), and staff with
               lb.reports.review list, read, claim, note and close them.
*/

import type { ReportDetailResponse, ReportNote, ReportRequest, ReportResponse, StaffReport, StaffReportsResponse } from '@lb/contract/api'
import { auditStatement, historyOf } from '../../../platform/db/audit.ts'
import { clientIp, HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { requireTurnstile } from '../../../platform/http/turnstile.ts'
import { buildRef, buildViewOf } from '../builds/lifecycle.ts'
import { uidToText } from '../../../platform/shared/ids.ts'
import {
  assignReportStatement, getReport, insertReportNoteStatement, insertReportStatement, openReports,
  type ReportNoteRow, reportNotes, type ReportRow, resolveReportStatement,
} from '../../db/moderation.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { optionalSession } from '../../../platform/auth/sessions.ts'
import { rateLimit } from '../../../platform/http/rateLimit.ts'
import { authorize, staffAudit as audit, staffName } from '../../../platform/auth/staff.ts'
import { historyEvent } from './history.ts'
import { hideOnBoard } from './builds.ts'
import { blockSubmissionId } from './submissions.ts'

const REASONS = new Set<ReportRequest['reason']>(['misread', 'not_owner', 'abuse', 'other'])

async function submitReport(context: RouteContext): Promise<Response> {
  const { request, env, now } = context
  const ip = clientIp(request)
  await rateLimit(env.REPORT_LIMIT, `report:${ip}`)
  const body = await readJsonBody<ReportRequest>(request)
  await requireTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, ip)
  if (typeof body.buildId !== 'string' || !REASONS.has(body.reason as ReportRequest['reason'])) {
    throw new HttpError('bad_request', 'pick a reason first')
  }
  if (body.details != null && (typeof body.details !== 'string' || body.details.length > 2000)) {
    throw new HttpError('bad_request', "that's over 2000 characters")
  }
  const session = await optionalSession(context)
  // only a build visible to others can be reported
  const found = await buildViewOf(env, body.buildId).catch(() => null)
  const state = found?.view.row.state
  if (!found || state !== 'active' || !found.view.row.verified) throw new HttpError('not_found', "this build isn't available")
  const build = { id: found.ref.id, uid: uidToText(found.view.row.uid) }
  const { id, statement } = insertReportStatement(env.DB, { buildId: build.id, subjectUid: build.uid,
    reason: body.reason as ReportRequest['reason'], details: body.details ?? null,
    reporterAccount: session?.accountId ?? null }, now)
  await env.DB.batch([statement, auditStatement(env.DB, { actorKind: session?.accountId ? 'account' : 'system', actorId: session?.accountId ?? null,
    action: 'report.create', subjectKind: 'build', subjectId: build.id,
    data: { reportId: id, reason: body.reason } }, now)])
  const response: ReportResponse = { reportId: id }
  return json(response, { status: 201 })
}

export const staffReport = (row: ReportRow): StaffReport => ({
  id: row.id, buildId: row.build_id, cardId: row.card_id, reason: row.reason, details: row.details, status: row.status,
  resolution: row.resolution, createdAt: row.created_at, resolvedAt: row.resolved_at, assignedTo: row.assigned_to, assignedAt: row.assigned_at,
  suggestion: suggestionOf(row.suggestion),
})

// a report's stored suggestion, or null when it has none or it does not parse
function suggestionOf(text: string | null): StaffReport['suggestion'] {
  if (!text) return null
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null) return null
    const { name, agrees } = value as { name?: unknown; agrees?: unknown }
    return typeof name === 'string' && name ? { name, agrees: agrees === true } : null
  } catch {
    return null
  }
}

const reportNote = (row: ReportNoteRow): ReportNote => ({ id: row.id, author: row.author, body: row.body, createdAt: row.created_at })

export async function reportOr404(db: D1Database, id: string): Promise<ReportRow> {
  const report = await getReport(db, id)
  if (!report) throw new HttpError('not_found', "couldn't find that report")
  return report
}

// GET /admin/reports/:id: the report, its notes and its build's history
async function reportDetail(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  const db = context.env.DB
  const report = await reportOr404(db, context.params.id)
  const [notes, history] = await Promise.all([reportNotes(db, report.id), report.build_id ? historyOf(db, 'build', report.build_id, 100)
    : report.card_id ? historyOf(db, 'card', report.card_id, 100) : []])
  const body: ReportDetailResponse = { report: staffReport(report),
    notes: notes.map(reportNote), history: history.map(historyEvent) }
  return json(body)
}

// POST /admin/reports/:id/assign { take }: assign the report to the caller, or unassign it
async function assignReport(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.reports.review')
  const db = context.env.DB
  const report = await reportOr404(db, context.params.id)
  const { take } = await readJsonBody(context.request)
  if (typeof take !== 'boolean') throw new HttpError('bad_request', 'send { take: boolean }')
  const to = take ? staffName(who) : null
  await db.batch([assignReportStatement(db, report.id, to, context.now),
    audit(context, who, { action: 'report.assign', subjectKind: 'report', subjectId: report.id, data: { to } })])
  return json(staffReport((await getReport(db, report.id))!))
}

// POST /admin/reports/:id/notes { body }
async function noteReport(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.reports.review')
  const db = context.env.DB
  const report = await reportOr404(db, context.params.id)
  const { body } = await readJsonBody(context.request)
  if (typeof body !== 'string' || !body.trim() || body.length > 2000) throw new HttpError('bad_request', 'a note is 1 to 2000 characters')
  const made = insertReportNoteStatement(db, { reportId: report.id, author: staffName(who), body: body.trim() }, context.now)
  await db.batch([made.statement, audit(context, who, { action: 'report.note', subjectKind: 'report', subjectId: report.id,
    data: { noteId: made.id } })])
  return json(reportNote((await reportNotes(db, report.id)).find((note) => note.id === made.id)!), { status: 201 })
}

async function listReports(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  const body: StaffReportsResponse = { reports: (await openReports(context.env.DB, 200)).map(staffReport) }
  return json(body)
}

async function resolveReport(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.reports.review')
  const body = await readJsonBody(context.request)
  if (body.status !== 'resolved' && body.status !== 'dismissed') throw new HttpError('bad_request', 'status is resolved or dismissed')
  // closing a report can also hide its build or block its submission, each with its own permission
  if (body.hideBuild) await authorize(context, 'lb.builds.moderate')
  if (body.blockCard) await authorize(context, 'lb.cards.moderate')
  const report = await getReport(context.env.DB, context.params.id)
  if (!report) throw new HttpError('not_found', "couldn't find that report")
  const db = context.env.DB
  if (body.hideBuild && !report.build_id) throw new HttpError('bad_request', 'this card made no build')
  const ref = report.build_id && (body.hideBuild || body.blockCard) ? buildRef(context.env, report.build_id) : null
  // hiding deletes the build's entries on its board; blocking uses the submission from the board (also for a hidden
  // build), or from the report when the submission has no build
  const submission = ref ? body.hideBuild ? await hideOnBoard(ref, who) : (await ref.board.build(ref.resonator, ref.local))?.card ?? null
    : body.blockCard ? report.card_id : null
  if (body.blockCard && submission) await blockSubmissionId(context, submission, who)
  await db.batch([
    resolveReportStatement(db, report.id, body.status, typeof body.resolution === 'string' ? body.resolution : null, context.now),
    audit(context, who, { action: `report.${body.status}`, subjectKind: 'report', subjectId: report.id,
      data: { hideBuild: !!body.hideBuild, blockCard: !!body.blockCard } }),
  ])
  return json({ ok: true })
}

export const routes: Route[] = [
  ['POST', '/reports', submitReport],
  ['GET', '/admin/reports', listReports],
  ['POST', '/admin/reports/:id', resolveReport],
  ['GET', '/admin/reports/:id', reportDetail],
  ['POST', '/admin/reports/:id/assign', assignReport],
  ['POST', '/admin/reports/:id/notes', noteReport],
]
