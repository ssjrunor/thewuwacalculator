/*
  Author: Runor Ewhro
  description: a build as a row in the public reads: its player, with hidden uids and anonymous players masked, the
               account's look and address, its scenario and its stats.
*/

import type { ActivityRow, BoardRow, BuildStats, ScenarioSummary } from '@lb/contract/api'
import type { RowLook } from '@app/contract/api'
import { sharedResonatorId } from '@lb/contract/identity'
import type { ApiEnv } from '../../../env.ts'
import { formatBuildId, uidToText } from '../../../platform/shared/ids.ts'
import { unpackStats } from '../../shared/statsPack.ts'
import { maskedSql } from '../../../platform/db/identity.ts'
import { scenarioCatalog, summaryOf } from '../../db/rulesets.ts'
import { profilesOf, rowLookOf } from '../../../platform/features/account/people.ts'
import { isOpen, rowsOf } from '../people/crossBoard.ts'
import type { PageRow, RowView } from '../../shared/board.ts'

// a ruleset's scenarios by id, and by resonator and cell
export async function scenarioNames(db: D1Database, rulesetId: string) {
  const catalog = await scenarioCatalog(db, rulesetId)
  const byCell = new Map<string, ScenarioSummary>()
  const byId = new Map<string, ScenarioSummary>()
  for (const row of catalog.values()) {
    const summary = summaryOf(row)
    byId.set(row.id, summary)
    byCell.set(`${row.resonator_id}:${row.cell}`, summary)
  }
  return { byId, byCell, ofKey: (key: string | null) => key == null ? null : byId.get(`${rulesetId}:${key}`) ?? null }
}

export const statsOf = (bytes: Uint8Array | null): BuildStats | null => bytes ? unpackStats(bytes) : null

// the row fields from a uid's account: its look and its profile address slug; not read for anonymous players
type Face = { look: RowLook | null; slug?: string }

export const NO_FACE: Face = { look: null }

export async function facesOf(db: D1Database, uids: string[]): Promise<(uid: string) => Face> {
  const profile = await profilesOf(db, uids)
  return (uid) => {
    const shown = profile(uid)
    return { look: rowLookOf(shown), ...(shown?.slug ? { slug: shown.slug } : {}) }
  }
}

type Who = { uid: string | null; name: string | null; region: string | null; anonymous?: true }

// the player fields a row shows: a hidden uid omits its server, and an anonymous player shows only the server
export function whoOf(player: { uid: string; name: string | null; region: string | null; hideUid: boolean; masked: boolean }): Who {
  return player.masked
    ? { uid: null, name: null, region: player.region, anonymous: true }
    : { uid: player.hideUid ? null : player.uid, name: player.name, region: player.hideUid ? null : player.region }
}

const pageWho = (row: PageRow) => whoOf({ uid: uidToText(row.uid), name: row.name, region: row.region == null ? null : String(row.region),
  hideUid: row.hideUid, masked: row.masked })

export function boardRow(resonator: number, row: PageRow, scenario: ScenarioSummary, face: Face): BoardRow {
  return {
    // a summary row without a form uses the shared id
    rank: row.rank, buildId: formatBuildId({ resonator, local: row.local }), formId: row.formId ?? sharedResonatorId(String(resonator)), ...pageWho(row), sequence: row.seq, score: row.score,
    damage: row.damage ?? 0, drawnAt: row.drawnAt, scenario, stats: statsOf(row.stats), sets: row.sets, dpr: row.dpr, ...face,
  }
}

// a stored build in a profile's or the feed's form
export function buildFields(buildId: string, resonatorId: string, row: RowView, names: Awaited<ReturnType<typeof scenarioNames>>) {
  return {
    buildId, resonatorId, formId: row.formId, scoring: row.scoring,
    rank: row.rank, total: row.total, score: row.score, damage: row.damage, sequence: row.seq, scenario: names.ofKey(row.cellKey),
    weaponId: row.weaponId, stats: statsOf(row.stats), sets: row.sets, dpr: row.dpr,
  }
}

export type UploadRow = { build_id: string; uid: string; resonator_id: string; at: number }

// uploads as feed rows, with standings from their boards and players from D1; an upload whose build is hidden or
// deleted, or whose player is not listed, is dropped
export async function uploadRows(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, uploads: UploadRow[]): Promise<ActivityRow[]> {
  if (!uploads.length) return []
  const [rows, names, { results: players }] = await Promise.all([rowsOf(env, uploads.map((upload) => upload.build_id)),
    scenarioNames(env.DB, rulesetId),
    env.DB.prepare(`SELECT p.uid, p.last_name, p.hide_uid, p.region, ${maskedSql('p')} AS masked FROM listed_players p
      WHERE p.uid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...new Set(uploads.map((upload) => upload.uid))]))
      .all<{ uid: string; last_name: string | null; hide_uid: 0 | 1; region: string | null; masked: 0 | 1 }>()])
  const byUid = new Map(players.map((player) => [player.uid, player]))
  const face = await facesOf(env.DB, players.filter((player) => !player.masked).map((player) => player.uid))
  return uploads.flatMap((upload): ActivityRow[] => {
    const row = rows.get(upload.build_id)
    const player = byUid.get(upload.uid)
    if (!isOpen(row) || !player) return []
    return [{
      ...buildFields(upload.build_id, upload.resonator_id, row, names),
      ...whoOf({ uid: player.uid, name: player.last_name, region: player.region, hideUid: player.hide_uid === 1, masked: player.masked === 1 }),
      ...(player.masked ? NO_FACE : face(player.uid)), previousScore: row.previousScore, at: upload.at,
    }]
  })
}
