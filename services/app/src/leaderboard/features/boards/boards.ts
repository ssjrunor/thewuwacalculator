/*
  Author: Runor Ewhro
  description: board responses: pages, the opening read, counts, the score field, the stat sample, pinned players'
               places, the boards index and the live ruleset with its Endstate Matrix table. builds and scores come
               from the boards (leaderboard/board/reads.ts), and players, documents and the catalog from D1.
*/

import type {
  BoardCountsResponse, BoardPinRow, BoardPinsResponse, BoardResponse, BoardSampleResponse, BoardsResponse,
  BoardStatSample, BoardStatsResponse, BoardViewResponse, LiveRulesetResponse, MatrixSummary, SampledStat,
} from '@lb/contract/api'
import { MATRIX_FILE, matrixSummaries, type MatrixFile } from '@lb/contract/matrix'
import type { RulesetManifest } from '@lb/contract/ruleset'
import type { ApiEnv } from '../../../env.ts'
import { HttpError } from '../../../platform/http/envelope.ts'
import { formatBuildId, parseBuildId, uidToText } from '../../../platform/shared/ids.ts'
import { unpackStats } from '../../shared/statsPack.ts'
import { maskedSql } from '../../../platform/db/identity.ts'
import { getRuleset, liveRulesetId } from '../../db/rulesets.ts'
import { profileCount } from '../people/profiles.ts'
import { boardOf } from '../../shared/stubs.ts'
import { rulesetKey, rulesetObject } from '../../shared/r2.ts'
import { erCursorText } from '../../board/reads.ts'
import type { ErPage, HeadRow, PageRow, SrFilter } from '../../shared/board.ts'
import { fromBase64 } from '../../../platform/shared/codec.ts'
import type { BoardQuery } from './params.ts'
import { NO_FACE, boardRow, facesOf, scenarioNames, whoOf } from './rows.ts'

export async function requireLiveRuleset(db: D1Database): Promise<string> {
  const id = await liveRulesetId(db)
  if (!id) throw new HttpError('not_found', 'no boards yet')
  return id
}

export async function board(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, query: BoardQuery): Promise<BoardResponse> {
  const page = await boardOf(env, query.resonator).page(query.resonator, query)
  if (!page) throw new HttpError('not_found', "this board isn't ready yet")
  if (page === 'pending') throw new HttpError('not_ready', 'this board is still sorting its builds by Energy Regen, try again in a bit')
  const response = await pageResponse(env, query.resonator, page)
  // an Energy Regen page returns its next cursor and how far down the board it read
  if (!query.er) return response
  const walked = page as unknown as Pick<ErPage, 'next' | 'searched'>
  return { ...response, next: walked.next ? erCursorText(walked.next) : null, searched: walked.searched }
}

// a board's opening read from one board object call: the first page, the field, the counts and the sample
export async function boardView(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, resonator: number, limit: number): Promise<BoardViewResponse> {
  const read = await boardOf(env, resonator).view(resonator, { offset: 0, limit })
  if (!read) throw new HttpError('not_found', "this board isn't ready yet")
  return {
    page: await pageResponse(env, resonator, read.page),
    stats: { rulesetId: read.field.rulesetId, resonatorId: String(resonator), total: read.field.total, field: read.field.field },
    counts: read.counts,
    sample: { rulesetId: read.sample.rulesetId, resonatorId: String(resonator), total: read.sample.total, sample: sampleOf(read.sample.sample) },
  }
}

// a page as the board object returns it
interface PageRead { rulesetId: string; total: number; offset: number; rows: Array<Parameters<typeof boardRow>[1]> }

async function pageResponse(env: Pick<ApiEnv, 'DB'>, resonator: number, page: PageRead): Promise<BoardResponse> {
  const [names, face] = await Promise.all([scenarioNames(env.DB, page.rulesetId),
    facesOf(env.DB, page.rows.filter((row) => !row.masked).map((row) => uidToText(row.uid)))])
  return {
    rulesetId: page.rulesetId, total: page.total, offset: page.offset,
    rows: page.rows.map((row) => boardRow(resonator, row, names.byCell.get(`${resonator}:${row.cell}`)!,
      row.masked ? NO_FACE : face(uidToText(row.uid)))),
  }
}

// pinned players' places on one board: each one's best listed build there (player_boards.listed), best first. a
// hidden uid matches only through a build of the player's, and anonymous players never (platform/db/people.ts playerByRef)
export async function boardPins(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, resonator: number, refs: { uids: string[]; builds: string[] }): Promise<BoardPinsResponse> {
  if (!refs.uids.length && !refs.builds.length) return { rows: [] }
  const pick = `SELECT pb.uid, pb.listed, p.last_name, p.region, p.hide_uid FROM player_boards pb JOIN listed_players p ON p.uid = pb.uid
    WHERE pb.resonator_id = ?1 AND pb.listed IS NOT NULL AND NOT ${maskedSql('p')}`
  const { results } = await env.DB.prepare(`${pick} AND p.hide_uid = 0 AND pb.uid IN (SELECT value FROM json_each(?2))
    UNION ${pick} AND pb.uid IN (SELECT a.uid FROM player_boards a WHERE a.active IN (SELECT value FROM json_each(?3)))`)
    .bind(String(resonator), JSON.stringify(refs.uids), JSON.stringify(refs.builds))
    .all<{ uid: string; listed: string; last_name: string | null; region: string | null; hide_uid: 0 | 1 }>()
  const found = results.flatMap((row) => {
    const key = parseBuildId(row.listed)
    return key && key.resonator === resonator ? [{ row, local: key.local }] : []
  })
  if (!found.length) return { rows: [] }
  const [views, face] = await Promise.all([boardOf(env, resonator).standings(resonator, found.map((x) => x.local)),
    facesOf(env.DB, found.map((x) => x.row.uid))])
  const rows = found.flatMap(({ row, local }, i): BoardPinRow[] => {
    const view = views[i]
    if (!view || view.state !== 'active' || view.ownerHidden || view.rank == null || view.score == null) return []
    const who = whoOf({ uid: row.uid, name: row.last_name, region: row.region, hideUid: row.hide_uid === 1, masked: false })
    return [{ rank: view.rank, buildId: formatBuildId({ resonator, local }), formId: view.formId, uid: who.uid, name: who.name,
      region: who.region, score: view.score, ...face(row.uid) }]
  })
  return { rows: rows.sort((a, b) => a.rank - b.rank) }
}

export async function boardCounts(env: Pick<ApiEnv, 'BOARDS'>, resonator: number, filter: SrFilter): Promise<BoardCountsResponse> {
  const counts = await boardOf(env, resonator).counts(resonator, filter)
  if (!counts) throw new HttpError('not_found', "this board isn't ready yet")
  return counts
}

export async function boardStats(env: Pick<ApiEnv, 'BOARDS'>, resonator: number): Promise<BoardStatsResponse> {
  const field = await boardOf(env, resonator).field(resonator)
  if (!field) throw new HttpError('not_found', "this board isn't ready yet")
  return { rulesetId: field.rulesetId, resonatorId: String(resonator), total: field.total, field: field.field }
}

export async function boardSample(env: Pick<ApiEnv, 'BOARDS'>, query: BoardQuery): Promise<BoardSampleResponse> {
  const read = await boardOf(env, query.resonator).sample(query.resonator, { pick: query.pick, filter: query.filter })
  if (!read) throw new HttpError('not_found', "this board isn't ready yet")
  return { rulesetId: read.rulesetId, resonatorId: String(query.resonator), total: read.total, sample: sampleOf(read.sample) }
}

const SAMPLED: readonly SampledStat[] = ['atk', 'hp', 'def', 'energyRegen', 'critRate', 'critDmg', 'attributeBonus', 'basicAttack', 'heavyAttack',
  'resonanceSkill', 'resonanceLiberation']

// the sample in columns, each value truncated to three decimals for display
function sampleOf(rows: Array<{ at: number; stats: Uint8Array }>): BoardStatSample {
  const stats = Object.fromEntries(SAMPLED.map((key) => [key, [] as number[]])) as Record<SampledStat, number[]>
  for (const row of rows) {
    const unpacked = unpackStats(row.stats)
    for (const key of SAMPLED) stats[key].push(Math.trunc(unpacked[key] * 1000) / 1000)
  }
  return { at: rows.map((row) => row.at), stats }
}

// every board's total and its first row, from D1, where each board writes them with its summary
export async function boards(env: Pick<ApiEnv, 'DB'>, rulesetId: string): Promise<BoardsResponse> {
  const { results } = await env.DB.prepare(`SELECT resonator_id, total, top, top_score, head, updated_at FROM boards
    WHERE ruleset_id = ? AND total > 0 ORDER BY resonator_id`).bind(rulesetId)
    .all<{ resonator_id: string; total: number; top: string; top_score: number | null; head: string | null; updated_at: number }>()
  const names = await scenarioNames(env.DB, rulesetId)
  const tops = results.map((row): PageRow | null => {
    if (!row.head) return null
    const head = JSON.parse(row.head) as HeadRow
    return { ...head, stats: head.stats ? fromBase64(head.stats) : null }
  })
  const [face, profiles] = await Promise.all([facesOf(env.DB, tops.flatMap((row) => row && !row.masked ? [uidToText(row.uid)] : [])),
    profileCount(env.DB)])
  return { rulesetId, profiles, boards: results.map((row, i) => {
    const top = tops[i]
    const resonator = Number(row.resonator_id)
    return {
      resonatorId: row.resonator_id, total: row.total, topScore: row.top_score ?? 0,
      topBuildId: (JSON.parse(row.top) as string[])[0] ?? '', updatedAt: row.updated_at,
      top: top ? boardRow(resonator, top, names.byCell.get(`${resonator}:${top.cell}`)!, top.masked ? NO_FACE : face(uidToText(top.uid))) : null,
    }
  }) }
}

// the live ruleset: its id, game version, go-live time, scenario names and Endstate Matrix table
export async function liveRuleset(env: Pick<ApiEnv, 'DB' | 'LB_DATA'>): Promise<LiveRulesetResponse> {
  const id = await requireLiveRuleset(env.DB)
  const [ruleset, names, matrix] = await Promise.all([getRuleset(env.DB, id), scenarioNames(env.DB, id), rulesetMatrix(env.LB_DATA, id)])
  return { rulesetId: id, gameVer: ruleset!.game_ver, liveAt: ruleset!.live_at, scenarios: [...names.byId.values()], matrix }
}

// a ruleset's Endstate Matrix table from its frozen game data, cached per isolate because published rulesets do not
// change. a ruleset packaged without the file scores without Matrix, and its table is empty
const matrixTables = new Map<string, Promise<Record<string, MatrixSummary>>>()
export function rulesetMatrix(bucket: R2Bucket, rulesetId: string): Promise<Record<string, MatrixSummary>> {
  let found = matrixTables.get(rulesetId)
  if (!found) {
    found = (async () => {
      const manifest = await (await bucket.get(rulesetKey(rulesetId, 'manifest.json')))?.json<RulesetManifest>()
      if (!manifest) throw new HttpError('not_found', `ruleset ${rulesetId} has no manifest`)
      const path = `${manifest.files.gameData.replace(/\/?$/, '/')}${MATRIX_FILE}`
      if (!manifest.hashes[path]) return {}
      const object = await rulesetObject(bucket, rulesetId, path, manifest)
      if (!object) throw new HttpError('not_found', `ruleset ${rulesetId} is missing ${path}`)
      return matrixSummaries(await object.json<MatrixFile>())
    })()
    found.catch(() => matrixTables.delete(rulesetId))
    matrixTables.set(rulesetId, found)
  }
  return found
}
