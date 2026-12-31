/*
  Author: Runor Ewhro
  description: reports, with their claiming staff member and notes, and the player each is about, so a player's
               reports are read without their boards.
*/

import { uuidv7 } from '../../platform/shared/ids.ts'

export interface ReportRow {
  id: string
  // null until a submission report's build is placed
  build_id: string | null
  // the refused submission a reader's report names
  card_id: string | null
  subject_uid: string | null
  reason: 'misread' | 'not_owner' | 'abuse' | 'other'
  details: string | null
  reporter_account: string | null
  status: 'open' | 'resolved' | 'dismissed'
  resolution: string | null
  created_at: number
  resolved_at: number | null
  assigned_to: string | null
  assigned_at: number | null
  // the doubts an automatic read report raised (a JSON list of ReportCheck), null for a report a person filed
  checks: string | null
  // what an ai check read for the report's doubt, as JSON ({ name, agrees }), or null
  suggestion: string | null
}

// the doubts an automatic read report can raise: a uid the card was refused for, a doubtful name, and levels the reader
// left blank
export type ReportCheck = 'uid' | 'name' | 'level' | 'weapon_level' | 'skill'

// a report's stored doubts; empty for a report a person filed or a list that does not parse
export const reportChecks = (row: Pick<ReportRow, 'checks'>): ReportCheck[] => {
  if (!row.checks) return []
  try {
    const parsed: unknown = JSON.parse(row.checks)
    return Array.isArray(parsed) ? parsed.filter((kind): kind is ReportCheck => typeof kind === 'string') : []
  } catch {
    return []
  }
}

export interface ReportNoteRow {
  id: string
  report_id: string
  author: string
  body: string
  created_at: number
}

export function insertReportStatement(db: D1Database, report: { buildId: string | null; cardId?: string | null
  subjectUid: string | null; reason: ReportRow['reason']; details: string | null; reporterAccount?: string | null
  checks?: ReportCheck[] | null; suggestion?: object | null }, now: number) {
  const id = uuidv7(now)
  return { id, statement: db.prepare(`INSERT INTO reports (id, build_id, card_id, subject_uid, reason, details, reporter_account,
      status, resolution, created_at, resolved_at, checks, suggestion) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, NULL, ?, ?)`)
    .bind(id, report.buildId, report.cardId ?? null, report.subjectUid, report.reason, report.details, report.reporterAccount ?? null, now,
      report.checks?.length ? JSON.stringify(report.checks) : null, report.suggestion ? JSON.stringify(report.suggestion) : null) }
}

// the open automatic reports about a card: filed with its id, or filed without a card id on one of its builds
export async function openCardCheckReports(db: D1Database, cardId: string, buildIds: Array<string | null>): Promise<ReportRow[]> {
  const builds = [...new Set(buildIds.filter((id): id is string => id !== null))]
  const { results } = await db.prepare(`SELECT * FROM reports WHERE status = 'open' AND checks IS NOT NULL
      AND (card_id = ?${builds.length ? ` OR build_id IN (${builds.map(() => '?').join(',')})` : ''}) ORDER BY created_at`)
    .bind(cardId, ...builds).all<ReportRow>()
  return results
}

// the open automatic reports about a uid's builds
export async function openUidCheckReports(db: D1Database, uid: string): Promise<ReportRow[]> {
  const { results } = await db.prepare(`SELECT * FROM reports WHERE subject_uid = ? AND status = 'open' AND checks IS NOT NULL
      ORDER BY created_at`).bind(uid).all<ReportRow>()
  return results
}

// the oldest open automatic reports, for reading their cards again
export async function openCheckReports(db: D1Database, limit: number): Promise<Array<Pick<ReportRow, 'id' | 'build_id' | 'card_id'>>> {
  const { results } = await db.prepare(`SELECT id, build_id, card_id FROM reports WHERE status = 'open' AND checks IS NOT NULL
      ORDER BY created_at LIMIT ?`).bind(limit).all<Pick<ReportRow, 'id' | 'build_id' | 'card_id'>>()
  return results
}

// a check's reading on the card's open reports that doubt the name, when a re-read finds a report already open
export const suggestOnCardReportsStatement = (db: D1Database, cardId: string, buildId: string, suggestion: object) =>
  db.prepare(`UPDATE reports SET suggestion = ? WHERE status = 'open' AND (card_id = ? OR build_id = ?)
      AND EXISTS (SELECT 1 FROM json_each(reports.checks) WHERE value = 'name')`).bind(JSON.stringify(suggestion), cardId, buildId)

// the doubts left on an open report, and the build it is about after its card was read again
export const narrowReportStatement = (db: D1Database, id: string, checks: ReportCheck[], buildId: string | null) =>
  db.prepare(`UPDATE reports SET checks = ?, build_id = coalesce(?, build_id) WHERE id = ? AND status = 'open'`)
    .bind(JSON.stringify(checks), buildId, id)

// whether a submission has an open report without a build, which a re-read does not duplicate
export const openSubmissionReport = (db: D1Database, submissionId: string) =>
  db.prepare(`SELECT id FROM reports WHERE card_id = ? AND build_id IS NULL AND status = 'open' LIMIT 1`).bind(submissionId).first<{ id: string }>()

// set the uid and build of a submission's reports after staff place it
export const attachSubmissionReportsStatement = (db: D1Database, submissionId: string, buildId: string, uid: string) =>
  db.prepare(`UPDATE reports SET build_id = ?, subject_uid = ? WHERE card_id = ? AND build_id IS NULL`).bind(buildId, uid, submissionId)

export async function openReports(db: D1Database, limit: number): Promise<ReportRow[]> {
  const { results } = await db.prepare(`SELECT * FROM reports WHERE status = 'open' ORDER BY created_at LIMIT ?`)
    .bind(limit).all<ReportRow>()
  return results
}

export const getReport = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM reports WHERE id = ?').bind(id).first<ReportRow>()

// the open-state predicate rejects a second resolution of a completed report
export const resolveReportStatement = (db: D1Database, id: string, status: 'resolved' | 'dismissed',
  resolution: string | null, now: number) =>
  db.prepare(`UPDATE reports SET status = ?, resolution = ?, resolved_at = ? WHERE id = ? AND status = 'open'`)
    .bind(status, resolution, now, id)

// assigns a report to a staff member, or unassigns it (null)
export const assignReportStatement = (db: D1Database, id: string, to: string | null, now: number) =>
  db.prepare('UPDATE reports SET assigned_to = ?, assigned_at = ? WHERE id = ?').bind(to, to ? now : null, id)

export function insertReportNoteStatement(db: D1Database, note: { reportId: string; author: string; body: string }, now: number) {
  const id = uuidv7(now)
  return { id, statement: db.prepare('INSERT INTO report_notes (id, report_id, author, body, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, note.reportId, note.author, note.body, now) }
}

export async function reportNotes(db: D1Database, reportId: string): Promise<ReportNoteRow[]> {
  const { results } = await db.prepare('SELECT * FROM report_notes WHERE report_id = ? ORDER BY created_at, id').bind(reportId).all<ReportNoteRow>()
  return results
}

// the reports on a build, or on every build of a uid, newest first
export async function reportsAbout(db: D1Database, about: { buildId: string } | { uid: string }): Promise<ReportRow[]> {
  const { results } = 'buildId' in about
    ? await db.prepare('SELECT * FROM reports WHERE build_id = ? ORDER BY created_at DESC').bind(about.buildId).all<ReportRow>()
    : await db.prepare('SELECT * FROM reports WHERE subject_uid = ? ORDER BY created_at DESC').bind(about.uid).all<ReportRow>()
  return results
}
