/*
  Author: Runor Ewhro
  description: scores builds in one scenario: scenario input, CombatScenario, program (programSource.ts), execution,
               then the score and its displayed contribution. types.ts has the contract types.
*/

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { ActionPlan } from '@/domain/rotationActions/types'
import { ensureResonatorData } from '@/data/gameData'
import type { InterpretationResult } from '@/engine/rotationGen'
import { createScenario, scenarioResonatorIds } from './scenario'
import { buildScenarioInput } from './scenarioInput'
import { scenarioBuildStats } from './buildStats'
import { hasScoringData } from './coverage'
import { withInputPeaks } from './peakControls'
import { scenarioReads } from './scoreReads'
import { PROGRAM_HASH_V, programDocumentOf, programDocumentText } from './program'
import { programFor, type ProgramMemo } from './programSource'
import { clock, type ExecutionGroup, type GroupScoringOptions, type ScenarioScore, type ScenarioScoringContext, type ScoreDetail,
  type ScoreTiming } from './types'

function row(def: ScenarioDef, status: ScenarioScore['status'], reason: string | null, detail: unknown,
  extra: Partial<ScenarioScore> = {}): ScenarioScore {
  return { scenarioId: def.id, status, damage: null, dpr: null, contribution: null, score: null,
    program: null, programText: null, programSha256: null, stats: null, input: null, anchors: null, anchorKey: null,
    energyRegen: null, erRepair: null, anchorSource: null, reads: null, reason, detail, ...extra }
}

// a build in a scenario, ready for generation: the scenario input and the CombatScenario built from it, with the
// seats' resonator data loaded, or the reason the build cannot be scored there
type Prepared =
  | { ok: true; input: ScenarioInput; scenario: CombatScenario }
  | { ok: false; reason: 'insufficient_data' | 'scenario_input'; detail: unknown }

async function prepare(snapshot: BuildSnapshot, def: ScenarioDef, context: ScenarioScoringContext): Promise<Prepared> {
  if (!hasScoringData(def)) return { ok: false, reason: 'insufficient_data', detail: { case: `${def.resonatorId}:${def.teamId}:${def.weapon.id}` } }
  const built = buildScenarioInput(snapshot, def, context.teammates, context.deps, { allowPartial: true })
  if (!built.ok) return { ok: false, reason: 'scenario_input', detail: { issues: built.issues, detail: built.detail } }
  await ensureResonatorData(scenarioResonatorIds(built.input))
  return { ok: true, input: built.input, scenario: createScenario(built.input) }
}

// a score's omissions: the input's, then the generator's
const omissionsOf = (input: ScenarioInput, result: Extract<InterpretationResult, { status: 'interpreted' }>) =>
  [...input.omissions ?? [], ...result.diagnostics.omissions ?? []]

export async function scoreScenario(snapshot: BuildSnapshot, def: ScenarioDef,
  context: ScenarioScoringContext): Promise<ScenarioScore> {
  return (await scoreScenarioGroup([snapshot], def, context))[0]
}

// scores builds in one scenario in order, sharing programs between builds that read alike for the generator
// (programSource.ts); each score has its own timing, with generation counted on the build that ran it
export async function scoreScenarioGroup(snapshots: readonly BuildSnapshot[], def: ScenarioDef, context: ScenarioScoringContext,
  options: GroupScoringOptions = {}): Promise<ScenarioScore[]> {
  const memo: ProgramMemo = new Map()
  const scores: ScenarioScore[] = []
  // a ruleset parses a plan on each read, so the group reads its team's once and every build keys, rebases and
  // generates on that one (read-only) object
  const plan = await context.plan(def.teamId)
  let at = 0
  const worn = new Map<string, readonly [string, number]>()
  for (const snapshot of snapshots) for (const echo of snapshot.echoes) worn.set(`${echo.id}|${echo.set}`, [echo.id, echo.set])
  const group: ExecutionGroup | undefined = snapshots.length > 1 ? { worn: [...worn.values()], left: () => snapshots.length - at,
    damageCheck: options.damageCheck ?? 0, ...(options.compileMin != null ? { compileMin: options.compileMin } : {}),
    random: options.random ?? Math.random } : undefined
  for (const [index, snapshot] of snapshots.entries()) {
    at = index
    const timing: ScoreTiming = {}
    const started = clock()
    let mark = started
    const lap = (stage: string) => { const now = clock(); timing[stage] = now - mark; mark = now }
    const detail = typeof options.detail === 'string' ? options.detail : options.detail?.[index] ?? 'full'
    const score = { ...await scoreOne(snapshot, def, plan, context, { lap, timing, memo, options, group, detail }),
      timing: { ...timing, total: clock() - started } }
    scores.push(score)
    options.onScore?.(score, index)
  }
  return scores
}

// hash of the program document for scoring a build in a scenario (ScenarioScore.programSha256), from the stored or
// shared program for its key; null when the build has no program there. `memo` stores programs between calls (one per
// scenario)
export async function scenarioProgramSha(snapshot: BuildSnapshot, def: ScenarioDef, context: ScenarioScoringContext,
  memo: ProgramMemo = new Map()): Promise<string | null> {
  const prepared = await prepare(snapshot, def, context)
  if (!prepared.ok) return null
  const { result } = await programFor(def, await context.plan(def.teamId), prepared.scenario, context, memo, {})
  if (result.status !== 'interpreted') return null
  return (await programDocumentText(programDocumentOf(def, result.scenario, omissionsOf(prepared.input, result)))).sha
}

// one build's run through a group
interface Run {
  lap: (stage: string) => void
  timing: ScoreTiming
  memo: ProgramMemo
  options: GroupScoringOptions
  group: ExecutionGroup | undefined
  detail: ScoreDetail
}

async function scoreOne(snapshot: BuildSnapshot, def: ScenarioDef, plan: ActionPlan | undefined, context: ScenarioScoringContext,
  { lap, timing, memo, options, group, detail }: Run): Promise<ScenarioScore> {
  try {
    const prepared = await prepare(snapshot, def, context)
    if (!prepared.ok) return row(def, 'unsupported', prepared.reason, prepared.detail)
    const built = prepared.input
    const input = structuredClone(built)
    const reads = scenarioReads(def, context.teammates, context.deps, snapshot.echoes)
    // stats are independent of the rotation, so every later row includes them; one scenario object serves both, because
    // stats only read it and generation uses a copy (rebaseInterpretation)
    const stats = scenarioBuildStats(built, prepared.scenario)
    lap('input')

    const made = await programFor(def, plan, prepared.scenario, context, memo, options)
    lap(made.source === 'generated' ? 'generate' : 'rebase')
    const provenance = { programSource: made.source, ...(made.mismatch ? { programMismatch: true } : {}) }
    const interpreted = made.result
    if (interpreted.status !== 'interpreted') {
      return row(def, 'unsupported', String(interpreted.diagnostics.code ?? 'interpretation'), interpreted.diagnostics, { stats, reads, ...provenance })
    }

    const { scenario } = interpreted
    const omissions = omissionsOf(input, interpreted)
    if (omissions.length) input.omissions = omissions
    const program = programDocumentOf(def, scenario, omissions)
    const { text: programText, sha: programSha256 } = await programDocumentText(program)
    const generated = { program, programText, programSha256, programV: PROGRAM_HASH_V, stats, input, reads, ...provenance }
    lap('program')

    const executed = await context.execute({ def, input: built, scenario, ...(omissions.length ? { omissions } : {}), ...(group ? { group } : {}),
      ...(detail !== 'full' ? { detail } : {}) })
    lap('execute')
    if (executed.timing) for (const [stage, ms] of Object.entries(executed.timing)) timing[`execute.${stage}`] = ms
    if (executed.status !== 'ok') return row(def, executed.status, executed.reason, executed.detail ?? null, generated)
    if (executed.omissions?.length) input.omissions = [...input.omissions ?? [], ...executed.omissions]
    if (!Number.isFinite(executed.damage) || executed.damage < 0 || !Number.isFinite(executed.score)) {
      return row(def, 'error', 'bad_execution', { damage: executed.damage }, generated)
    }
    return row(def, 'ok', input.omissions?.length ? 'partial_data' : null, input.omissions ?? null, {
      ...generated, input: executed.peaks ? withInputPeaks(input, executed.peaks) : input,
      damage: executed.damage, score: executed.score, anchors: executed.anchors, anchorKey: executed.anchorKey, anchorSource: 'offline',
      energyRegen: executed.energyRegen ?? null, erRepair: executed.erRepair ?? null,
      ...(executed.fightEnergyRegen != null ? { fightEnergyRegen: executed.fightEnergyRegen } : {}),
      contribution: executed.contribution ?? null, dpr: executed.contribution?.damage ?? executed.dpr ?? null,
      ...(executed.damageModel ? { damageModel: executed.damageModel } : {}), ...(executed.damageMismatch ? { damageMismatch: true } : {}),
      ...(executed.dprMismatch ? { dprMismatch: true } : {}), ...(executed.lean ? { lean: true as const } : {}),
    })
  } catch (error) {
    return row(def, 'error', 'exception', { message: error instanceof Error ? error.message : String(error) })
  }
}
