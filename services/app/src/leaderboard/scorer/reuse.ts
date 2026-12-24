/*
  Author: Runor Ewhro
  description: selects per score which of a build's scores on the replaced ruleset a rollout reuses, without running
               the engine. reused and rescaled cells return to the board as results, and the rest for group scoring
               under the same job.
*/

// the board sends a build's job as one reuse message with its old numbers (BoardDO.send), and the build's old detail
//   object lists each score's reads (CellDetail.deps)
// rescore: its reads differ in name or hash, the new offline anchors have no exact state for the build's measured
//   energy regen (or it was not measured), its repair differs under the new requirement (anchorErRequirement) or uses
//   another repair rule (ER_REPAIR_RULE)
// rescale: only its offline anchor state changed, so the score is the stored damage over the new anchors
//   (scoreFormula.ts buildScore), and a short repair stays 0
// keep: no read changed and its offline anchor is the same
// a cell offered by program (OldCellBody.program) is reused or rescaled only when the new generator's program for the
//   build has the old score's hash

import {
  anchorErRequirement, verifiedAnchorFor, buildScore, ER_REPAIR_RULE, overPerfect, readRulesetUnits, readsHold, scenarioProgramSha,
  scenarioReads, type ProgramMemo, type ScoreAnchors, type ScoringSession,
} from '@lb/scoring'
import { scenarioParts, type ScenarioAnchorsFile, type ScenarioDef } from '@lb/contract/ruleset'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { scoredMember } from '@lb/contract/scenarioInput'
import { getRuleset } from '../db/rulesets.ts'
import { formatBuildId } from '../../platform/shared/ids.ts'
import { unpackSnapshot } from '../shared/snapshotPack.ts'
import type { ScorerEnv } from '../../env.ts'
import type { CellResult } from '../shared/board.ts'
import type { OldCellBody, ReuseMessage } from '../shared/messages.ts'
import { fromBase64, gunzipJson } from '../../platform/shared/codec.ts'
import type { CellDetail, DetailObject } from '../shared/detail.ts'
import { detailKey } from '../shared/r2.ts'
import { SCORE_FLAGS } from '../shared/score.ts'
import { bucketFiles, loadScoringSession, scoringContext } from './session.ts'

type Deps = NonNullable<CellDetail['deps']>

export interface ReuseOutcome {
  // reused and rescaled cells, for the board
  results: CellResult[]
  // the job's cells to score, which the board sends in groups
  rescore: ReuseMessage['cells']
  kept: number
  rescaled: number
}

// the result for one old score on the new ruleset: unchanged, rescaled to new anchors, or null to score again
type CellDecision =
  | { kind: 'keep' }
  | { kind: 'rescale'; score: number; flags: number; anchors: ScoreAnchors; deps: Deps }
  | null

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((unit, i) => unit === b[i])

const sameAnchors = (a: ScoreAnchors, b: CellDetail['anchors']) => !!b && a.baselineDamage === b.baselineDamage &&
  a.benchDamage === b.benchDamage && a.perfectDamage === b.perfectDamage

interface DecideInput {
  // the units the score reads on the new ruleset (scenarioReads)
  reads: readonly string[]
  // unit hashes of the old and the new ruleset
  before: ReadonlyMap<string, string>
  after: ReadonlyMap<string, string>
  old: Pick<OldCellBody, 'status' | 'damage' | 'flags'>
  detail: Pick<CellDetail, 'deps' | 'anchors'>
  // the new ruleset's offline anchors for the scenario, or null
  file: ScenarioAnchorsFile | null
  sequence: number
}

// apply the rules in the header to one score
function decideCell({ reads, before, after, old, detail, file, sequence }: DecideInput): CellDecision {
  const deps = detail.deps
  if (!deps) return null
  if (!sameList(reads, deps.reads) || !readsHold(reads, before, after)) return null
  // score a cell anchored on the new ruleset
  if (old.status !== 'ok') return old.status === 'unsupported' && !file ? { kind: 'keep' } : null
  if (!file || deps.anchorSource !== 'offline' || deps.energyRegen == null) return null
  const erRepair = deps.erRepair ?? null
  // whether the energy regen repair under the new ruleset equals the scored one: none, or the same requirement in the
  // fight. a build whose character screen is short of the requirement plus the reference's buffs is compared by its
  // stored in-fight energy regen
  const submittedEr = erRepair?.from ?? deps.energyRegen
  const requirement = anchorErRequirement(file, sequence)
  let needsRepair = false
  if (requirement && submittedEr != null && submittedEr < requirement.below + requirement.buff) {
    if (deps.fightEnergyRegen == null) return null
    needsRepair = deps.fightEnergyRegen < requirement.below + requirement.buff
  }
  if (needsRepair !== Boolean(erRepair) || (erRepair && erRepair.required !== requirement!.target + requirement!.buff)) return null
  // redo a repair made under another rule
  if (erRepair && erRepair.rule !== ER_REPAIR_RULE) return null
  const hit = verifiedAnchorFor(file, sequence, deps.energyRegen)
  if (!hit) return null
  const { anchors, anchorKey } = hit
  if (anchorKey === deps.anchorKey && sameAnchors(anchors, detail.anchors)) return { kind: 'keep' }
  const score = erRepair?.short ? 0 : old.damage == null ? null : buildScore(old.damage, anchors)
  if (score == null) return null
  // recheck the rescaled score against perfect and preserve every other flag
  const flags = (old.flags & ~SCORE_FLAGS.overPerfect) | (overPerfect(score) ? SCORE_FLAGS.overPerfect : 0)
  return { kind: 'rescale', score, flags, anchors, deps: { ...deps, anchorKey } }
}

// a ruleset's units, read once per isolate and checked against its published manifest hash; null for rulesets without
// units
const unitsCache = new Map<string, Promise<ReadonlyMap<string, string> | null>>()
function unitsOf(env: ScorerEnv, rulesetId: string, manifestSha256: string): Promise<ReadonlyMap<string, string> | null> {
  let units = unitsCache.get(rulesetId)
  if (!units) {
    units = readRulesetUnits(bucketFiles(env.LB_DATA, rulesetId), manifestSha256)
    units.catch(() => unitsCache.delete(rulesetId))
    unitsCache.set(rulesetId, units)
  }
  return units
}

// the reuse message's job: its reused cells, rescaled cells and cells to score
export async function reuseCells(env: ScorerEnv, message: ReuseMessage): Promise<ReuseOutcome> {
  const everything: ReuseOutcome = { results: [], rescore: message.cells, kept: 0, rescaled: 0 }
  const fromRow = await getRuleset(env.DB, message.fid)
  if (!fromRow) return everything
  const buildId = formatBuildId({ resonator: message.res, local: message.local })
  const [session, before, object] = await Promise.all([
    loadScoringSession(env, message.rid),
    unitsOf(env, message.fid, fromRow.manifest_sha256),
    env.LB_DATA.get(detailKey(message.did ?? message.fid, message.res, buildId)),
  ])
  const after = await session.ruleset.units()
  // without units to compare, or the old scores' reads, every cell is scored
  if (!before || !after || !object) return everything
  const detail = await gunzipJson<DetailObject>(await object.arrayBuffer())
  // programs are made only for cells offered on their program, from the stored rotations as in scoring
  const memos = new Map<string, ProgramMemo>()
  const context = await scoringContext(env, session)
  const programOf: ProgramHash = (def, snapshot) => {
    let memo = memos.get(def.id)
    if (!memo) memos.set(def.id, memo = new Map())
    return scenarioProgramSha(snapshot, def, context, memo)
  }
  return decideAll(message, session, detail, before, after, programOf)
}

// the hash of the program for scoring a build in a scenario (scenarioProgramSha), or null
type ProgramHash = (def: ScenarioDef, snapshot: BuildSnapshot) => Promise<string | null>

// compare each cell of the job with its old score and detail
export async function decideAll(message: ReuseMessage, session: ScoringSession, detail: DetailObject,
  before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>, programOf?: ProgramHash): Promise<ReuseOutcome> {
  const outcome: ReuseOutcome = { results: [], rescore: [], kept: 0, rescaled: 0 }
  const snapshot = unpackSnapshot(fromBase64(message.snap))
  const old = new Map(message.old.map((cell) => [cell.key, cell]))
  const rescore: ReuseMessage['cells'] = []
  for (const cell of message.cells) {
    const oldCell = old.get(cell.key)
    const stored = detail.cells[cell.key]
    const def = session.ruleset.defById.get(`${message.rid}:${cell.key}`)
    if (!oldCell || !stored || !def) { rescore.push(cell); continue }
    // the scored seat's sequence in the scored run
    const sequence = (stored.input && scoredMember(stored.input)?.sequence) ?? snapshot.resonator.sequence
    const decision = decideCell({
      reads: scenarioReads(def, session.ruleset.teammates, session.deps, snapshot.echoes), before, after, old: oldCell, detail: stored,
      file: await session.ruleset.anchorsFor(def.id), sequence,
    })
    if (!decision) { rescore.push(cell); continue }
    // a cell offered by program is reused only when the new generator makes the same program
    if (oldCell.program && !(stored.program && programOf && await programOf(def, snapshot) === stored.program)) { rescore.push(cell); continue }
    const rescaled = decision.kind === 'rescale'
    const kept: CellDetail = rescaled ? { ...stored, anchors: decision.anchors, deps: decision.deps } : stored
    outcome.results.push({
      rs: message.rs, local: message.local, gen: message.gen, cell: cell.cell, status: oldCell.status,
      score: rescaled ? decision.score : oldCell.score, damage: oldCell.damage, dpr: oldCell.dpr,
      flags: rescaled ? decision.flags : oldCell.flags, reason: oldCell.reason, weapon: Number(scenarioParts(cell.key).weaponId),
      stats: oldCell.stats ? fromBase64(oldCell.stats) : null, detail: JSON.stringify(kept),
    })
    if (rescaled) outcome.rescaled += 1
    else outcome.kept += 1
  }
  outcome.rescore = rescore
  // every cell reused: the job reads the old object, so no detail is sent or written
  if (!rescore.length && !outcome.rescaled && outcome.results.length === message.cells.length) {
    for (const result of outcome.results) {
      result.detail = null
      result.detailFrom = message.did ?? message.fid
    }
  }
  return outcome
}
