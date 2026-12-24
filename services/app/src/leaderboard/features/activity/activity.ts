/*
  Author: Runor Ewhro
  description: recent uploads for the app: the activity strip, the filtered activity list and an account's follow
               feed.
*/

import type { ActivityResponse, ActivityRow } from '@lb/contract/api'
import type { ApiEnv } from '../../../env.ts'
import { HttpError } from '../../../platform/http/envelope.ts'
import { parseBuildId } from '../../../platform/shared/ids.ts'
import { maskedSql } from '../../../platform/db/identity.ts'
import { followedUploads } from '../../db/social.ts'
import { type UploadRow, uploadRows } from '../boards/rows.ts'

// the strip shows fifteen local days; sixteen covers them in any time zone
const ACTIVITY_SPAN_MS = 16 * 24 * 3600 * 1000

export const SLOT_MS = 15 * 60 * 1000

export async function activity(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, limit: number, now = Date.now(),
  from?: number): Promise<ActivityResponse> {
  const since = now - ACTIVITY_SPAN_MS
  // the per-board counts cover the days the page shows (from its first local midnight), else the whole span
  const boardsFrom = from == null ? since : Math.min(now, Math.max(since, Math.floor(from / SLOT_MS) * SLOT_MS))
  const [uploads, counted, topped, perBoard, totals] = await env.DB.batch([
    env.DB.prepare('SELECT build_id, uid, resonator_id, at FROM recent_uploads WHERE shown = 1 ORDER BY at DESC LIMIT ?').bind(limit),
    // counted as uploads are added and removed (upload_slots, updated by triggers on recent_uploads)
    env.DB.prepare(`SELECT q, entries FROM upload_slots WHERE q >= ? AND entries > 0 ORDER BY q`).bind(Math.floor(since / SLOT_MS)),
    // an upload is at #1 when its build is one of its board's tied best
    env.DB.prepare(`SELECT CAST(r.at / ${SLOT_MS} AS INTEGER) AS q, COUNT(*) AS tops FROM boards b, json_each(b.top) t
      JOIN recent_uploads r ON r.build_id = t.value WHERE b.ruleset_id = ?1 AND r.shown = 1 AND r.at >= ?2 GROUP BY q`).bind(rulesetId, since),
    env.DB.prepare(`SELECT resonator_id, COUNT(*) AS entries FROM recent_uploads WHERE shown = 1 AND at >= ? GROUP BY resonator_id`)
      .bind(boardsFrom),
    // ranked: on a live board; kept: every stored build (totals.kept_builds)
    env.DB.prepare(`SELECT (SELECT COALESCE(SUM(total), 0) FROM boards WHERE ruleset_id = ?) AS ranked,
      (SELECT COALESCE(MAX(n), 0) FROM totals WHERE key = 'kept_builds') AS kept`).bind(rulesetId),
  ]) as [D1Result<UploadRow>, D1Result<{ q: number; entries: number }>, D1Result<{ q: number; tops: number }>,
    D1Result<{ resonator_id: string; entries: number }>, D1Result<{ ranked: number; kept: number }>]
  const tops = new Map(topped.results.map((row) => [row.q, row.tops]))
  return {
    rulesetId,
    rows: await uploadRows(env, rulesetId, uploads.results),
    slots: counted.results.map((slot) => ({ at: slot.q * SLOT_MS, entries: slot.entries, tops: tops.get(slot.q) ?? 0 })),
    builds: { ranked: totals.results[0]?.ranked ?? 0, unranked: Math.max(0, (totals.results[0]?.kept ?? 0) - (totals.results[0]?.ranked ?? 0)) },
    boards: { from: boardsFrom, counts: perBoard.results.map((row) => ({ resonatorId: row.resonator_id, entries: row.entries })) },
  }
}

// the activity list's filters, parsed from the route; the list pages through every recent upload
interface ActivityFilter {
  start: number | null
  end: number | null
  rank: 1 | 10 | null
  // the session's own uids; null when the list is not filtered to them
  own: string[] | null
  // pins: boards, uids that show their digits, and builds whose owners are the pinned players
  pins: { boards: string[]; uids: string[]; builds: string[] } | null
  // a search: player names containing `name`, or uploads on `boards`
  search: { name: string; boards: string[] } | null
  cursor: { at: number; id: string } | null
}

export const ACTIVITY_PAGE_MAX = 100

// candidates read per round and per request: the boards check a rank filter, so a filled page can need many uploads;
// a request that reaches its cap returns a cursor
const SCAN_BATCH = 200

const SCAN_CAP = 1200

const activityCursorText = (row: { at: number; buildId: string }) => `${row.at}.${row.buildId}`

export function parseActivityCursor(text: string): { at: number; id: string } {
  const dot = text.indexOf('.')
  const at = Number(text.slice(0, dot))
  const id = text.slice(dot + 1)
  if (dot < 1 || !Number.isSafeInteger(at) || !parseBuildId(id)) throw new HttpError('bad_request', 'bad cursor')
  return { at, id }
}

export async function activityRows(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, filter: ActivityFilter,
  limit: number): Promise<{ rows: ActivityRow[]; next: string | null }> {
  if (filter.own && !filter.own.length) return { rows: [], next: null }
  const pins = filter.pins
  if (pins && !pins.boards.length && !pins.uids.length && !pins.builds.length) return { rows: [], next: null }
  const where = ['r.shown = 1']
  const binds: unknown[] = []
  const bind = (value: unknown) => { binds.push(value); return `?${binds.length}` }
  const each = (values: string[]) => `(SELECT value FROM json_each(${bind(JSON.stringify(values))}))`
  if (filter.start != null) where.push(`r.at >= ${bind(filter.start)}`)
  if (filter.end != null) where.push(`r.at < ${bind(filter.end)}`)
  if (filter.rank === 1) {
    where.push(`r.build_id IN (SELECT t.value FROM boards b, json_each(b.top) t WHERE b.ruleset_id = ${bind(rulesetId)})`)
  }
  if (filter.own) where.push(`r.uid IN ${each(filter.own)}`)
  if (pins) {
    // a player who hides their uid is matched only through one of their builds, and an anonymous player never, as in a
    // board's pins
    where.push(`(r.resonator_id IN ${each(pins.boards)}
      OR r.uid IN (SELECT p.uid FROM listed_players p WHERE p.uid IN ${each(pins.uids)} AND p.hide_uid = 0 AND NOT ${maskedSql('p')})
      OR r.uid IN (SELECT a.uid FROM player_boards a JOIN listed_players p ON p.uid = a.uid
        WHERE a.active IN ${each(pins.builds)} AND NOT ${maskedSql('p')}))`)
  }
  if (filter.search) {
    // an anonymous player's name is excluded from the search
    const like = `%${filter.search.name.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    where.push(`(r.resonator_id IN ${each(filter.search.boards)}
      OR EXISTS (SELECT 1 FROM listed_players p WHERE p.uid = r.uid AND NOT ${maskedSql('p')} AND p.last_name LIKE ${bind(like)} ESCAPE '\\'))`)
  }
  const sql = (cursor: { at: number; id: string } | null) => {
    const clauses = [...where]
    const extra: unknown[] = []
    if (cursor) {
      clauses.push(`(r.at < ?${binds.length + 1} OR (r.at = ?${binds.length + 1} AND r.build_id < ?${binds.length + 2}))`)
      extra.push(cursor.at, cursor.id)
    }
    return env.DB.prepare(`SELECT r.build_id, r.uid, r.resonator_id, r.at FROM recent_uploads r WHERE ${clauses.join(' AND ')}
      ORDER BY r.at DESC, r.build_id DESC LIMIT ?${binds.length + extra.length + 1}`).bind(...binds, ...extra, SCAN_BATCH)
  }
  const rows: ActivityRow[] = []
  let cursor = filter.cursor
  for (let scanned = 0; scanned < SCAN_CAP;) {
    const { results } = await sql(cursor).all<UploadRow>()
    scanned += results.length
    const found = await uploadRows(env, rulesetId, results)
    for (const row of found) {
      if (filter.rank != null && (row.rank == null || row.rank > filter.rank)) continue
      rows.push(row)
      if (rows.length === limit) return { rows, next: activityCursorText(row) }
    }
    if (results.length < SCAN_BATCH) return { rows, next: null }
    const last = results[results.length - 1]
    cursor = { at: last.at, id: last.build_id }
  }
  return { rows, next: cursor ? activityCursorText({ at: cursor.at, buildId: cursor.id }) : null }
}

// an account's follow feed: uploads from the boards and players it follows, newest first
export async function followFeed(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, accountId: string, limit: number): Promise<ActivityRow[]> {
  const { results } = await env.DB.prepare(`SELECT build_id, uid, resonator_id, at FROM (${followedUploads('?1', '0', '?2')})
    ORDER BY at DESC LIMIT ?2`).bind(accountId, limit).all<UploadRow>()
  return uploadRows(env, rulesetId, results)
}
