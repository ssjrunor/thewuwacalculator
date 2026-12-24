/*
  Author: Runor Ewhro
  description: a build page and one cell's detail: cells with their ranks on the live ruleset, the masked snapshot,
               the showcase card, and each cell's input and damage split, with lean breakdowns filled on request.
*/

import { type BuildDetailResponse, type CellDetailResponse, type ScenarioCell, scoredTeamDamage } from '@lb/contract/api'
import type { ScenarioInput } from '@lb/contract/scenarioInput'
import { type CardDoc, loadoutKey } from '@lb/contract/documents'
import type { ApiEnv } from '../../../env.ts'
import { HttpError } from '../../../platform/http/envelope.ts'
import { parseBuildId, SEED_LOCAL_FLOOR, uidToText } from '../../../platform/shared/ids.ts'
import { unpackSnapshot } from '../../shared/snapshotPack.ts'
import { getPlayer, isMasked } from '../../../platform/db/identity.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import { currentSlugOf, linkOf } from '../../../platform/db/accounts.ts'
import { boardOf } from '../../shared/stubs.ts'
import type { BuildView } from '../../shared/board.ts'
import { gunzipJson } from '../../../platform/shared/codec.ts'
import type { CellDetail, DetailObject } from '../../shared/detail.ts'
import { detailKey, seedTemplateKey } from '../../shared/r2.ts'
import { shownDocuments } from '../../../platform/features/documents/documents.ts'
import { scenarioNames, statsOf } from '../boards/rows.ts'

// a build's detail object (R2), written once its job finishes; null until then
async function detailOf(env: Pick<ApiEnv, 'LB_DATA'>, rulesetId: string, resonator: number, buildId: string,
  detailId: string | null): Promise<DetailObject | null> {
  // a seeded build reads its board's template (leaderboard/features/devdata/seed.ts), and a build reused whole by a rollout reads
  // the object of its source ruleset
  const local = parseBuildId(buildId)?.local ?? 0
  const object = await env.LB_DATA.get(local >= SEED_LOCAL_FLOOR ? seedTemplateKey(rulesetId, resonator)
    : detailKey(detailId ?? rulesetId, resonator, buildId))
  return object ? asScoredOn(await gunzipJson<DetailObject>(await object.arrayBuffer()), rulesetId) : null
}

// a reused score's stored input has its source ruleset's scenario id; replace it with the id of the build's current
// cell, which the card checks
function asScoredOn(detail: DetailObject, rulesetId: string): DetailObject {
  for (const [key, cell] of Object.entries(detail.cells)) {
    if (cell.input && cell.input.scenarioId !== `${rulesetId}:${key}`) cell.input = { ...cell.input, scenarioId: `${rulesetId}:${key}` }
  }
  return detail
}

// one build's page; the caller checks visibility, and `own` is the owner's view (with pending images and an anonymous
// owner's name)
export async function buildDetail(env: Pick<ApiEnv, 'DB' | 'LB_DATA' | 'BOARDS'>, resonator: number, buildId: string, view: BuildView,
  own: boolean): Promise<BuildDetailResponse> {
  const uid = uidToText(view.row.uid)
  // a board the live ruleset does not score has no cells, and its builds can still be opened
  const [player, rulesetId] = await Promise.all([getPlayer(env.DB, uid), view.row.rulesetId ?? liveRulesetId(env.DB)])
  if (!player) throw new HttpError('not_found', "this build isn't available")
  if (!rulesetId) throw new HttpError('not_found', 'no boards yet')
  const resonatorId = String(resonator)
  // the card looks belong to the account, for every build of the resonator across its uids
  const link = await linkOf(env.DB, uid)
  const loadout = link ? loadoutKey(link.account_id, resonatorId) : null
  const [names, docs, detail] = await Promise.all([scenarioNames(env.DB, rulesetId),
    loadout ? shownDocuments(env.DB, ['card'], [loadout], own) : Promise.resolve(new Map()),
    view.row.cellKey ? detailOf(env, rulesetId, resonator, buildId, view.row.detailId) : Promise.resolve(null)])
  // only the active, shown build is ranked; other builds have scores without a rank
  const ranked = view.row.state === 'active' && !view.row.ownerHidden
  const bestDetail = view.row.cellKey ? await filledDetail(env, resonator, buildId, view.row.cellKey, detail?.cells[view.row.cellKey] ?? null) : null
  const cells: ScenarioCell[] = view.cells.map((cell) => {
    const scenario = names.ofKey(cell.key)!
    const kept = cell.key === view.row.cellKey ? bestDetail : detail?.cells[cell.key] ?? null
    return {
      scenario, status: cell.status, reason: cell.reason, score: cell.score, damage: cell.damage, dpr: cell.dpr,
      teamDpr: scoredTeamDamage(cell, scenario.resonatorId, kept?.contribution?.team, repaired(kept)), rank: ranked ? cell.rank : null, total: ranked ? cell.total : null,
    }
  })
  const best = view.row.cellKey ? cells.find((cell) => cell.scenario.id === `${rulesetId}:${view.row.cellKey}`) ?? null : null
  const snapshot = unpackSnapshot(view.snap)
  // mask the response uid and the nested snapshot, except in an anonymous player's own view
  const anonymous = isMasked(player) && !own
  const masked = player.hide_uid === 1 || anonymous
  const slug = link && !anonymous ? await currentSlugOf(env.DB, link.account_id) : null
  return {
    rulesetId, buildId, uid: masked ? null : uid, name: anonymous ? null : player.last_name,
    ...(anonymous ? { anonymous: true } : {}), ...(slug ? { slug } : {}),
    scoringStatus: view.scoringStatus,
    verified: view.row.verified, submittedAt: view.row.submittedAt, drawnAt: view.row.drawnAt,
    snapshot: masked ? { ...snapshot, uid: '', ...(anonymous ? { name: null } : {}) } : snapshot,
    best, cells,
    // before any scenario is scored, the stats are the submitted build's: its weapon, no teammates
    stats: statsOf(view.row.stats),
    scoredInput: (bestDetail?.input as ScenarioInput | undefined) ?? null,
    bestContribution: bestDetail?.contribution ?? null,
    card: (loadout ? docs.get(`card:${loadout}`) as CardDoc | undefined : undefined) ?? null,
  }
}

// whether a cell's score used an energy regen repair, whose damage differs from the stored breakdown
export const repaired = (cell: CellDetail | null): boolean => !!cell?.deps?.erRepair && !cell.deps.erRepair.short

// a cell's detail with its breakdown; a lean cell is filled by its board, or by a fill in progress, and a failed fill
// returns it without a contribution
async function filledDetail(env: Pick<ApiEnv, 'BOARDS'>, resonator: number, buildId: string, key: string,
  cell: CellDetail | null): Promise<CellDetail | null> {
  if (!cell?.lean) return cell
  const local = parseBuildId(buildId)?.local
  if (local == null) return cell
  return await boardOf(env, resonator).fillCell(resonator, local, key).catch((error) => {
    console.error('fill failed', buildId, key, error)
    return null
  }) ?? cell
}

// one scored cell's stored detail, with its breakdown filled
export async function storedCell(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null): Promise<CellDetail> {
  if (!scenarioId.startsWith(`${rulesetId}:`)) throw new HttpError('not_found', "that team and weapon isn't available for this build")
  const key = scenarioId.slice(rulesetId.length + 1)
  const cell = await filledDetail(env, resonator, buildId, key, (await detailOf(env, rulesetId, resonator, buildId, detailId))?.cells[key] ?? null)
  if (!cell) throw new HttpError('not_found', 'no details for this team and weapon yet')
  return cell
}

// one scored cell's input and damage split, from the build's detail object
export async function cellDetail(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null): Promise<CellDetailResponse> {
  const cell = await storedCell(env, resonator, buildId, rulesetId, scenarioId, detailId)
  return { scenarioId, contribution: cell.contribution ?? null, input: (cell.input as ScenarioInput | null) ?? null,
    anchors: cell.anchors ?? null, programSha256: cell.program ?? null }
}
