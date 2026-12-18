/*
  Author: Runor Ewhro
  description: executes rotation steps and collects damage results.
*/

import { normalizeRotationSelect } from './selectValue'
import { forEachRotationSkillModifier, rotationCoreModifiers, rotationGlobalModifiers } from './formulaModifiers'
import type {
  DamageFeature,
  EffectScope,
  FeatDef,
  RotationNode,
  RotVl,
  RtChng,
  SourceState,
} from '@/domain/gameData/contracts'
import {
  extractLoopExecutionBody,
  readPassForks,
  resolveLoopPassBody,
} from '@/domain/gameData/loopPasses.ts'
import { stripRotationNotes } from '@/domain/gameData/rotationNotes.ts'
import {
  makeOffTuneSealState,
  planOffTuneSeal,
  planOffTuneSealOrder,
  startOffTuneSeal,
  stepOffTuneSeal,
  type OffTuneSealPlan,
  type OffTuneSealState,
} from '@/engine/rotation/offTuneSeal.ts'
import {
  normalizeFeatureAttachments,
  stripFeatureAttachments,
  type RotFeatureNode,
} from '@/domain/gameData/rotationAttached.ts'
import {
  getRotFormulaStatKey,
  ROT_FORMULA_STAT_DEFS,
  type RotFormulaStatKey,
  type RotFormulaStats,
} from '@/domain/gameData/rotationFormulaStats'
import type { CombatGraph, SlotId } from '@/domain/entities/combatGraph'
import { findCombatPart, rbldCmbtPart } from '@/engine/runtime/combatGraph'
import type { ResRuntime, ResSeed } from '@/domain/entities/runtime'
import { cloneEchoLoadout } from '@/domain/entities/inventoryStorage'
import type {
  DamageResult,
  OffTuneHit,
  OffTuneSource,
  OffTuneTrace,
  SkillAggType,
  SkillDef,
  TuneShifting,
} from '@/domain/entities/stats'
import type { EnemyProfile } from '@/domain/entities/appState'
import {
  listEquippedSourceStates,
  makeRuntimeCat,
} from '@/engine/services/runtimeSourceService'
import { makeTeamComp } from '@/engine/gameData/teamComposition'
import {
  getNegFfctCm,
  getNegFfctEn,
  negEffectsFor,
} from '@/engine/gameData/negativeEffects'
import { getTuneStrainMaxForTeam } from '@/engine/gameData/tuneStrain'
import { UNISON_BOON_RUNTIME_PATH, UNISON_BOON_TEAM_PATH, unisonBoonMaxForRuntimes } from '@/domain/gameData/unisonBoon'
import { getEnemyMaxOffTune } from '@/engine/formulas/tuneRupture'
import { getSrcNumMax } from '@/engine/gameData/controlOptions'
import { readRtPath, writeBjctPat, writeRtPaths } from '@/domain/gameData/runtimePath'
import { getOwnForKey, listStatesFor } from '@/data/catalog/gameDataService'
import {
  listMnlSclrWrites,
  listMnlTopStatWrites,
  type MnlSclrWrite,
  type MnlTopStatWrite,
} from '@/engine/manualBuffs'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { cloneSlotRml } from '@/engine/runtime/defaults'
import { cloneSlotLuo } from '@/engine/runtime/runtimeMaterialization'
import { countEchoSets } from '@/engine/pipeline/buildCombatContext'
import {
  calcNumericSkillDamage,
  calcNumericPlaneSkillDamage,
  calcNumericPlaneSkillDamageScoreInto,
  calcPackedSkillDamageScoreInto,
  type NumericDamageMemo,
  resolveNumericEffectiveStats,
  type CalcSkillDamageOptions,
  type DamageCombatState,
} from '@/engine/formulas/damage'
import {
  NUMERIC_FINAL_CELL_COUNT,
  finalTopCell,
} from '@/engine/rotation/numericLayout.ts'
import { evalCond, evalForm } from '@/engine/effects/evaluator'
import { getNumericCombatTeam, makeParticipantBasePool } from '@/engine/pipeline/buildCombatContext'
import type { CombatContext } from '@/engine/pipeline/types'
import { prprRtSkll } from '@/engine/pipeline/prepareRuntimeSkill'
import { resolveSkill } from '@/engine/pipeline/resolveSkill'
import {
  compileRotationPlan,
  ROT_FLAG_ENABLED,
  ROT_OP_CONDITION,
  ROT_OP_FEATURE,
  ROT_OP_NOTE,
  ROT_OP_REPEAT,
  ROT_OP_UPTIME,
  ROT_VALUE_BOOLEAN,
  ROT_VALUE_DEFAULT,
  ROT_VALUE_NUMBER,
  ROT_VALUE_STRING,
  ROT_WRITE_ADD,
  ROT_WRITE_TOGGLE,
  type CompiledRotationBlock,
  type CompiledRotationPlan,
} from '@/engine/rotation/compiler.ts'
import {
  checkpointNumericTeam,
  beginNumericRotationTargets,
  evaluateNumericCondition,
  forkNumericTeam,
  materializeNumericCombat,
  materializeNumericLane,
  readNumericRuntime,
  setNumericActiveLane,
  writeNumericEffectScale,
  writeNumericEnemy,
  writeNumericRoute,
  numericOtherTargets,
  mergeNumericRoutes,
  snapshotNumericRoutes,
  diffNumericRoutes,
  writeNumericRuntime,
  syncNumericTeam,
  type NumericTeamState,
  type ContributionWrite,
  type SkillScalarWrite,
  prepareNumericSkill,
  primeNumericTraces,
  rebaseNumericTeamEchoStats,
  numericTeammateReplayKey,
  rollbackNumericTeam,
} from '@/engine/effects/numericTeam.ts'
import type {
  DamageInvocation,
  DetailedRunOpts,
  InspectEntry,
  NumericScore,
  ProgramOpts,
  ProgramResult,
  RunDetail,
  RunMetrics,
  SimulationOpts,
} from '@/engine/rotation/runTypes.ts'
export type {
  DamageInvocation,
  DetailedRunOpts,
  InspectEntry,
  InspectValue,
  NumericScore,
  ProgramOpts,
  ProgramResult,
  RunDetail,
  RunMetrics,
  SimulationOpts,
} from '@/engine/rotation/runTypes.ts'

// the stack values for repeated negative-effect hits, for one feature with several applications while stacks decay.
// example: startStacks=5, instances=4, stableWidth=2 becomes [5, 5, 4, 4]
function mkNegFfctStc(startStacks: number, instances: number, stableWidth: number): number[] {
  const nrmlStck = Math.max(0, Math.floor(startStacks))
  const instanceCount = Math.max(1, Math.floor(instances))
  const stableCount = Math.max(1, Math.floor(stableWidth))
  const series: number[] = []

  for (let index = 0; index < instanceCount; index += 1) {
    const stackValue = nrmlStck - Math.floor(index / stableCount)
    if (stackValue <= 0) {
      break
    }

    series.push(stackValue)
  }

  return series
}

// merge two damage results into one, for a feature simulated several times with different stack counts
function mrgDmgRslts(
  left: DamageResult,
  right: DamageResult,
): DamageResult {
  return {
    normal: left.normal + right.normal,
    crit: left.crit + right.crit,
    avg: left.avg + right.avg,
    subHits: left.subHits.map((hit, index) => ({
      ...hit,
      normal: hit.normal + (right.subHits[index]?.normal ?? 0),
      crit: hit.crit + (right.subHits[index]?.crit ?? 0),
      avg: hit.avg + (right.subHits[index]?.avg ?? 0),
    })),
  }
}

type RotNspcSnapshot = Pick<
  InspectEntry,
  'runtimeById' | 'selectedTargetsByRuntimeId' | 'activeResonatorId' | 'enemy'
>

interface RotPartStt {
  // runtime seed of this participant
  seed: ResSeed

  // current runtime state for this participant
  runtime: ResRuntime

  // this participant's fixed lane in the packed layout
  lane: number
}

type RotPartRt = Pick<RotPartStt, 'seed' | 'runtime'>

// overlay values are temporary writes by rotation nodes; the base graph and runtime are unchanged
type RotVrlyVl = string | number | boolean
const ROT_FORMULA_INDEX = new Map(
  ROT_FORMULA_STAT_DEFS.map((definition, index) => [definition.key, index]),
)

interface RotVrlyStt {
  // incremented by every overlay write, for trace identity and branch comparison
  version: number

  // runtime and combat revisions are separate, so formula-only writes do not invalidate a materialized team graph and
  // combat contexts
  runtimeVersion: number
  combatVersion: number

  // temporary runtime-path writes per resonator
  rtPthsByRejq: Record<string, Record<string, RotVrlyVl>>

  // temporary routing-path writes per resonator
  routingPaths: Record<string, Record<string, RotVrlyVl>>

  // temporary enemy writes shared across the run
  enemyPaths: Record<string, RotVrlyVl>

  // temporary active-resonator selection used by active/activeOther effect scopes
  activeResonatorId?: string

  // partial uptime setup writes leave marker and state conditions truthy for body evaluation, with data-driven effects
  // gated by those paths scaled
  effectScalesByRuntimePath: Record<string, Record<string, number>>
}

export interface RunEnvironment {
  prmrResId: string
  initialActiveResId: string
  prmrSlotId: SlotId
  enemy: EnemyProfile
  graph: CombatGraph

  // cached seed lookup for all possible participants
  seedLookup: Record<string, ResSeed>
  catalogByResonator: Record<string, ReturnType<typeof makeRuntimeCat>>

  // authored numeric bounds, cached by the target path condition nodes write, so execution builds source catalogs once
  stateDefsByResonator: Record<string, Record<string, SourceState>>
  enemyStateDefs: Record<string, SourceState>
  numericBase: NumericTeamState

  kernelMetrics: {
    scalarFeatures: number
  }
}

const preparedRotationProgramBrand: unique symbol = Symbol('PreparedRotationProgram')
const preparedRotationProgramCache = new WeakMap<RotationNode[], PreparedRotationProgram>()

// opaque execution input from `prepareRotationProgram`: the normalized items in a readonly branded wrapper, which
// excludes raw authored node arrays
export interface PreparedRotationProgram {
  readonly items: readonly RotationNode[]
  readonly plan: CompiledRotationPlan
  readonly [preparedRotationProgramBrand]: true
}

interface RotationExec {
  environment: RunEnvironment
  program: CompiledRotationPlan | null
  overlay: RotVrlyStt
  // score and tape execution mutate one compact shadow state, which branches clone once
  mutableOverlay: boolean
  numericTeam: NumericTeamState
  formulaRegisters: Float64Array
  // enemy off-tune accumulated since the last authored tune break entry
  offTune: number
  // latest Shifting applied by an executed hit, consumed by the next break
  tuneShifting: TuneShifting | null
  // execution-order cooldown state following the latest tune break
  offTuneSeal: OffTuneSealState

  // lazily resolved runtime snapshots for the current overlay version
  rslvRtCch: Record<string, { version: number; runtime: ResRuntime }>

  // the graph for the current overlay version, built on first use and rebuilt after a change
  mtrlGrphVrsn: number
  mtrlGrph: CombatGraph | null
  dirtyGraphIds: Set<string>

  // branch weight for result aggregation paths that weight rows
  weight: number

  // summary runs record numeric totals and skip per-hit detail allocation
  detail: RunDetail

  // inspection snapshots are taken only for the state browser
  inspectSnapshots: boolean

  // reuse one participant and routing snapshot across consecutive feature rows with the same immutable overlay
  nspcSnapshotCache: WeakMap<RotVrlyStt, RotNspcSnapshot>

  // accumulated feature result rows produced so far
  entries: DamageFeature[]
  captureEntries: boolean
  captureNodeIds: ReadonlySet<string> | null

  // rowless execution adds into one float64 triple per team member, without allocation in the feature hot path
  scoreIds: readonly string[]
  scoreIndexById: Record<string, number>
  scoreValues: Float64Array | null
  normalizedScoreValues: Float64Array | null
  // optional rowless aggregation filter; null preserves the general score api
  scoreAggregationType: SkillAggType | null
  scoreResonatorIds?: ReadonlySet<string>
  damageMemo?: NumericDamageMemo

  // six reusable scalar cells: one accumulated triple and one evaluation triple, which replace DamageResult and sub-hit
  // row allocation in score-only execution
  damageScratch: Float64Array
  formulaFinalScratch: Float64Array
  combatScratch: DamageCombatState
  combatBaseByLane: DamageCombatState[]
  combatBaseRevisionByLane: Int32Array
  activeEnemyCache: { version: number; value: EnemyProfile }
  onDamageInvocation?: (invocation: DamageInvocation) => void
  onDamageScore?: ProgramOpts['onDamageScore']
  onFeatureUse?: ProgramOpts['onFeatureUse']
  onConditionUse?: ProgramOpts['onConditionUse']
  allowedFeatureKeys?: ProgramOpts['allowedFeatureKeys']
  featureRunOrdinals: Map<string, number>

  // optional read-only per-node execution trace used by rotation inspectors
  nspcNtrs: InspectEntry[] | null

  // active loop run numbers, keyed by loop id, for trace/display context
  actLoopRuns: Record<string, number>
  actLoopRunqi: Record<string, number>
  // product of enclosing loop run counts, updated with `actLoopRunqi` at loop boundaries for all damage evaluations
  loopDivisor: number

  // a monotonic id distinguishes hits from separate feature invocations; scoped branches clone state, and the shared
  // counter makes ids unique across them
  invocationGroup: { value: number }
  // shared invocation counter across scoped branches
  metrics: RunMetrics
}

function dmgOptionsFor(detail: RunDetail): CalcSkillDamageOptions | undefined {
  return detail === 'summary' ? { includeSubHits: false } : undefined
}

// attach the current loop context to inspection entries, for the ui's loop run labels
function withLoopNspc(
  state: RotationExec,
): Pick<InspectEntry, 'loopRuns' | 'loopRunCnts'> {
  return {
    ...(Object.keys(state.actLoopRuns).length > 0 ? { loopRuns: { ...state.actLoopRuns } } : {}),
    ...(Object.keys(state.actLoopRunqi).length > 0 ? { loopRunCnts: { ...state.actLoopRunqi } } : {}),
  }
}

// capture the materialized graph only for feature rows, whose inspectors read the state at the selected loop run
function withFeatNspc(
  state: RotationExec,
): RotNspcSnapshot {
  if (!state.inspectSnapshots) {
    return {}
  }

  const cached = state.nspcSnapshotCache.get(state.overlay)
  if (cached) {
    return cached
  }

  const graph = state.overlay.combatVersion === 0 ? getBaseGraph(state) : getMatGrph(state)
  const runtimeById: Record<string, ResRuntime> = {}
  const selectedTargetsByRuntimeId: Record<string, Record<string, string | null>> = {}

  for (const participant of Object.values(graph.participants)) {
    runtimeById[participant.resonatorId] = participant.runtime
    selectedTargetsByRuntimeId[participant.resonatorId] = {
      ...participant.slot.routing.selectedTargetsByOwnerKey,
    }
  }

  const snapshot: RotNspcSnapshot = {
    runtimeById,
    selectedTargetsByRuntimeId,
    activeResonatorId: getActResId(state),
    enemy: getActEnemy(state),
  }
  state.nspcSnapshotCache.set(state.overlay, snapshot)
  return snapshot
}

// append one inspection entry when inspection mode is enabled, else return the same state
function ppndNspcEnt(
  state: RotationExec,
  entry: Omit<InspectEntry, 'loopRuns' | 'loopRunCnts' | 'runtimeById' | 'selectedTargetsByRuntimeId' | 'activeResonatorId' | 'enemy'>,
): RotationExec {
  if (!state.nspcNtrs || (state.captureNodeIds && !state.captureNodeIds.has(entry.nodeId))) {
    return state
  }

  state.nspcNtrs.push({
    ...entry,
    ...withLoopNspc(state),
    ...(entry.nodeType === 'feature' ? withFeatNspc(state) : {}),
  })
  return state
}

// build the evaluator scope for effect conditions and formulas: source, target and active runtimes, team makeup, echo
// set counts and optional enemy data
function buildScope(
  runtime: ResRuntime,
  source: FeatDef['source'],
  actRt: ResRuntime = runtime,
  tgtRt: ResRuntime = runtime,
  enemy?: EnemyProfile,
): EffectScope {
  const teamMemIds = Array.from(
    new Set([actRt.id, ...actRt.build.team.filter((memberId): memberId is string => Boolean(memberId))]),
  )
  const team = makeTeamComp(teamMemIds)

  return {
    sourceRuntime: runtime,
    targetRuntime: tgtRt,
    activeRuntime: actRt,
    context: {
      team,
      source,
      sourceRuntime: runtime,
      targetRuntime: tgtRt,
      activeRuntime: actRt,
      targetRuntimeId: tgtRt.id,
      activeResonatorId: actRt.id,
      teamMemberIds: teamMemIds,
      echoSetCounts: countEchoSets(runtime.build.echoes),
      enemy,
    },
  }
}

// direct node gating reads enabled; authored condition nodes execute separately
function shldRunRotNo(
  node: RotationNode,
  compiledFlags?: number,
): boolean {
  return compiledFlags !== undefined
    ? Boolean(compiledFlags & ROT_FLAG_ENABLED)
    : !('enabled' in node && node.enabled === false)
}

function sumSkillHits(skill: Pick<SkillDef, 'hits'>): number {
  return skill.hits.reduce((total, hit) => total + hit.multiplier * hit.count, 0)
}

const EMPTY_SCALAR_WRITES: readonly SkillScalarWrite[] = []
const EMPTY_RATE_WRITES: readonly ContributionWrite[] = []

// display name of a buff's source resonator
function laneName(state: RotationExec, lane: number): string {
  const resonatorId = state.numericTeam.program.laneIds[lane]
  if (!resonatorId) return ''
  return state.environment.seedLookup[resonatorId]?.name ?? ''
}

const OFF_TUNE_SCALARS = ['offTune', 'directOffTune'] as const
const OFF_TUNE_RATE_STATS = ['offTuneBuildupRate'] as const

function resolvedOffTune(
  skill: Pick<SkillDef, 'damageEntries' | 'offTune'>,
  formula?: RotFormulaStats,
): number {
  const base = skill.damageEntries?.reduce(
    (total, entry) => total + (entry.weakness ?? 0) * entry.count,
    0,
  ) ?? 0
  return base + (skill.offTune ?? 0) + (formula?.offTuneAdd ?? 0)
}

function formatOffTune(value: number, max: number): string {
  return `${value}/${max}`
}

// rebuild the unrounded gauge contributions from the register's operands; captured entries list every hit and buff
// behind the final value
function traceOffTune(
  skill: SkillDef,
  scalarWrites: readonly SkillScalarWrite[],
  manualWrites: readonly MnlSclrWrite[],
  manualRateWrites: readonly MnlTopStatWrite[],
  rateWrites: readonly ContributionWrite[],
  // a lane's member, used to label a source
  nameOfLane: (lane: number) => string,
  casterName: string,
  formula: RotFormulaStats | undefined,
  rate: number,
  max: number,
  repeats: number,
  before: number,
  after: number,
  reset: boolean,
  sealed: boolean,
  afterBreak: boolean,
  resume: 'mark' | 'default' | null,
): OffTuneTrace {
  const hits: OffTuneHit[] = []
  let hitTotal = 0
  for (const entry of skill.damageEntries ?? []) {
    const weakness = entry.weakness ?? 0
    if (weakness === 0) continue
    const total = weakness * entry.count
    hits.push({ label: entry.label, count: entry.count, weakness, total })
    hitTotal += total
  }

  // prefix an effect's name with its casting lane, because two members can grant the same effect
  const sourceName = (write: ContributionWrite): string => {
    const effect = getOwnForKey(write.ownerKey)?.label
    const from = nameOfLane(write.sourceLane)
    if (!effect) return from || 'Buff'
    return from ? `${from}: ${effect}` : effect
  }

  const named = (field: 'offTune' | 'directOffTune', catalog: number): [OffTuneSource[], number] => {
    const sources: OffTuneSource[] = []
    let buffed = 0
    for (const write of manualWrites) {
      if (write.field !== field) continue
      buffed += write.value
      sources.push({ label: write.label, value: write.value })
    }
    for (const write of scalarWrites) {
      if (write.field !== field) continue
      buffed += write.value
      sources.push({ label: sourceName(write), value: write.value })
    }
    // the trace is read from the resolved skill, so the catalog's own share is the remainder after the buffs, which makes
    // the parts sum to the total when a skill variant or subhit changes it
    const own = catalog - buffed
    if (own !== 0) sources.unshift({ label: skill.label, value: own })
    return [sources, catalog]
  }

  const [pre, preFromSkill] = named('offTune', skill.offTune ?? 0)
  const formulaAdd = formula?.offTuneAdd ?? 0
  if (formulaAdd !== 0) pre.push({ label: 'Node formula', value: formulaAdd })
  const preTotal = preFromSkill + formulaAdd
  const [post, postTotal] = named('directOffTune', skill.directOffTune ?? 0)

  // split the applied rate among caster and team sources, with any remainder from node formulas or base pools on the
  // caster, so source rows sum to the applied rate
  const rateSources: OffTuneSource[] = []
  let rateBuffed = 0
  for (const write of manualRateWrites) {
    rateBuffed += write.value
    rateSources.push({ label: write.label, value: write.value })
  }
  for (const write of rateWrites) {
    rateBuffed += write.value
    rateSources.push({ label: sourceName(write), value: write.value })
  }
  rateSources.unshift({ label: casterName, value: rate - rateBuffed })

  const rated = (hitTotal + preTotal) * rate
  return {
    before,
    after,
    max,
    reset,
    sealed,
    afterBreak,
    resume,
    crest: !reset && !sealed && after >= max && before < max,
    held: !reset && !sealed && after >= max && before >= max,
    hits,
    hitTotal,
    pre,
    preTotal,
    rate,
    rateSources,
    rated,
    post,
    postTotal,
    repeats,
    gain: after - before,
  }
}

function addSkillMv(skill: SkillDef, value: number): SkillDef {
  const delta = value / 100
  if (delta === 0 || skill.multiplier <= 0) {
    return skill
  }

  if (skill.hits.length === 0) {
    return {
      ...skill,
      multiplier: skill.multiplier + delta,
    }
  }

  const scale = (skill.multiplier + delta) / skill.multiplier
  const hits = skill.hits.map((hit) => ({
    ...hit,
    multiplier: hit.multiplier * scale,
  }))

  return {
    ...skill,
    multiplier: sumSkillHits({ hits }),
    hits,
  }
}

function scaleSkillMv(skill: SkillDef, value: number): SkillDef {
  const scale = 1 + value / 100
  if (scale === 1) {
    return skill
  }

  if (skill.hits.length === 0) {
    return {
      ...skill,
      multiplier: skill.multiplier * scale,
    }
  }

  const hits = skill.hits.map((hit) => ({
    ...hit,
    multiplier: hit.multiplier * scale,
  }))

  return {
    ...skill,
    multiplier: sumSkillHits({ hits }),
    hits,
  }
}

function applyFormulaMv(skill: SkillDef, formula: RotFormulaStats): SkillDef {
  const mvAdd = formula.mvAdd ?? 0
  const mvScale = formula.mvScale ?? 0

  if (mvAdd === 0 && mvScale === 0) {
    return skill
  }

  const scale = 1 + mvScale / 100

  if (isNegFfctArch(skill.archetype) && typeof skill.fixedMv === 'number') {
    return {
      ...skill,
      fixedMv: (skill.fixedMv + mvAdd) * scale,
    }
  }

  if ((skill.archetype === 'tuneRupture' || skill.archetype === 'hack') && skill.hits.length === 0) {
    const current = skill.tuneRuptureScale ?? 16
    return {
      ...skill,
      tuneRuptureScale: (current + mvAdd) * scale,
    }
  }

  return scaleSkillMv(addSkillMv(skill, mvAdd), mvScale)
}

function applyFormulaToSkill(skill: SkillDef, formula: RotFormulaStats): SkillDef {
  let nextSkill = applyFormulaMv(skill, formula)

  if ((formula.fixedDmg ?? 0) !== 0) {
    nextSkill = {
      ...nextSkill,
      fixedDmg: (nextSkill.fixedDmg ?? 0) + (formula.fixedDmg ?? 0),
    }
  }

  if ((formula.fixedMv ?? 0) !== 0 && isNegFfctArch(nextSkill.archetype)) {
    nextSkill = {
      ...nextSkill,
      fixedMv: (nextSkill.fixedMv ?? 0) + (formula.fixedMv ?? 0),
    }
  }

  if (nextSkill.archetype === 'tuneRupture') {
    return {
      ...nextSkill,
      tuneRuptureCritRate: (nextSkill.tuneRuptureCritRate ?? 0) + (formula.critRate ?? 0) / 100,
      tuneRuptureCritDmg: (nextSkill.tuneRuptureCritDmg ?? 1) + (formula.critDmg ?? 0) / 100,
    }
  }

  if (isNegFfctArch(nextSkill.archetype)) {
    return {
      ...nextSkill,
      negativeEffectCritRate: (nextSkill.negativeEffectCritRate ?? 0) + (formula.critRate ?? 0) / 100,
      negativeEffectCritDmg: (nextSkill.negativeEffectCritDmg ?? 1) + (formula.critDmg ?? 0) / 100,
    }
  }

  return nextSkill
}

// scale the main multiplier of a skill without a hit table, or each hit of a multi-hit skill and recompute its total
// multiplier
function scaleSkill(skill: SkillDef, multiplier: number): SkillDef {
  if (multiplier === 1) {
    return skill
  }
  if ((skill.fixedDmg ?? 0) > 0) {
    skill = { ...skill, fixedDmg: Math.max(1, skill.fixedDmg ?? 0) * multiplier }
  }

  if (skill.hits.length === 0) {
    return {
      ...skill,
      multiplier: skill.multiplier * multiplier,
    }
  }

  const hits = skill.hits.map((hit) => ({
    ...hit,
    multiplier: hit.multiplier * multiplier,
  }))

  return {
    ...skill,
    multiplier: sumSkillHits({ hits }),
    hits,
  }
}

// extract one hit from the full skill for a sub-hit feature, else return the skill unchanged
const featureSkillCache = new WeakMap<SkillDef, WeakMap<FeatDef, SkillDef>>()
function slcSkllForFe(skill: SkillDef, feature: FeatDef): SkillDef {
  if (feature.variant !== 'subHit' || typeof feature.hitIndex !== 'number') {
    return skill
  }
  const cached = featureSkillCache.get(skill)?.get(feature)
  if (cached) return cached

  const damageEntry = feature.damageEntryId
    ? skill.damageEntries?.find((entry) =>
      entry.id === feature.damageEntryId || entry.replacesEntryId === feature.damageEntryId)
    : undefined
  const hitIndex = damageEntry?.hitIndex ?? feature.hitIndex
  const hit = skill.hits[hitIndex]
  if (!hit) {
    return skill.tuneShifting ? { ...skill, tuneShifting: undefined } : skill
  }

  const hitTblEnt = skill.hitTable?.[hitIndex]

  const selected: SkillDef = {
    ...skill,
    label: feature.label,
    ...(damageEntry
      ? {
        skillType: damageEntry.skillType,
        element: damageEntry.element,
        scaling: damageEntry.scaling,
        damageEntries: [damageEntry],
      }
      : {}),
    multiplier: hit.multiplier,
    hits: [{ ...hit, count: 1 }],
    ...(skill.tuneShifting ? {
      tuneShifting: skill.tuneShifting.filter((application) =>
        !application.hitIndices || application.hitIndices.includes(hitIndex)),
    } : {}),
    hitTable: hitTblEnt ? [{
      ...hitTblEnt,
      count: 1,
      values: hitTblEnt?.values ?? [],
    }] : undefined,
  }
  let byFeature = featureSkillCache.get(skill)
  if (!byFeature) featureSkillCache.set(skill, byFeature = new WeakMap())
  byFeature.set(feature, selected)
  return selected
}

// multiply a full damage result by a branch weight
function scaleResult(result: DamageResult, weight: number) {
  if (weight === 1) {
    return result
  }

  return {
    normal: result.normal * weight,
    crit: result.crit * weight,
    avg: result.avg * weight,
    subHits: result.subHits.map((hit) => ({
      ...hit,
      normal: hit.normal * weight,
      crit: hit.crit * weight,
      avg: hit.avg * weight,
    })),
  }
}

// hide zero-output negative-effect feature rows, for the same archetype set as the score path, so empty stack states
// have no result rows
function shldNcldFeat(skill: SkillDef, result: DamageResult): boolean {
  return !(getNegFfctCm(skill.archetype) && result.avg <= 0)
}

function runtimeStatePathKey(path: string): string {
  return `runtime.${path.replace(/^runtime\./, '')}`
}

function enemyStatePathKey(path: string): string {
  return path.replace(/^context\./, '')
}

function stateDefsByPath(
  states: SourceState[],
  pathKey: (path: string) => string,
): Record<string, SourceState> {
  const definitions: Record<string, SourceState> = {}
  for (const state of states) {
    definitions[pathKey(state.path)] ??= state
  }
  return definitions
}

// prepare a rotation run's inputs: the primary slot, the enemy, the graph and the seed lookup for all participants
export function prepareRunEnv(
  context: CombatContext,
  seed: ResSeed,
): RunEnvironment {
  const graph = context.graph
  const prmrPart = graph.participants[context.targetSlotId]
  if (!prmrPart) {
    throw new Error(`Missing primary participant in combat graph for slot ${context.targetSlotId}`)
  }

  const seedLookup: Record<string, ResSeed> = {
    [seed.id]: seed,
  }
  const stateDefsByResonator: Record<string, Record<string, SourceState>> = {}
  const catalogByResonator: Record<string, ReturnType<typeof makeRuntimeCat>> = {}

  for (const participant of Object.values(graph.participants)) {
    let partSeed: ResSeed | null | undefined = seedLookup[participant.resonatorId]
    if (!partSeed) {
      partSeed = getResSeedBy(participant.resonatorId)
      if (partSeed) {
        seedLookup[participant.resonatorId] = partSeed
      }
    }

    stateDefsByResonator[participant.resonatorId] = stateDefsByPath(
      listEquippedSourceStates(participant.runtime, partSeed),
      runtimeStatePathKey,
    )
    catalogByResonator[participant.resonatorId] = makeRuntimeCat(participant.runtime, partSeed)
  }

  return {
    prmrResId: prmrPart.resonatorId,
    initialActiveResId: graph.participants[graph.activeSlotId]?.resonatorId ?? prmrPart.resonatorId,
    prmrSlotId: context.targetSlotId,
    enemy: context.enemy,
    graph,
    seedLookup,
    catalogByResonator,
    stateDefsByResonator,
    enemyStateDefs: stateDefsByPath(
      listStatesFor('enemy', context.enemy.id),
      enemyStatePathKey,
    ),
    numericBase: getNumericCombatTeam({
      graph,
      targetSlotId: context.targetSlotId,
      enemy: context.enemy,
    }),
    kernelMetrics: {
      scalarFeatures: 0,
    },
  }
}

// prepared catalogs, routing and teammate lanes are fixed during Echo search
export function prepareEchoCandidateRunEnv(
  environment: RunEnvironment,
  runtime: ResRuntime,
  reuseEffects: boolean,
): RunEnvironment {
  const slotId = findCombatPart(environment.graph, runtime.id)
  if (!slotId) throw new Error(`Missing candidate participant ${runtime.id}`)
  const previous = environment.graph.participants[slotId]!
  // only Echoes and their initialized controls vary, so reuse the graph's progression, weapon, team and rotation,
  // including canonical slot flags for candidates whose main flag is on another slot
  runtime = {
    ...previous.runtime,
    build: { ...previous.runtime.build, echoes: cloneEchoLoadout(runtime.build.echoes) },
    state: { ...previous.runtime.state, controls: runtime.state.controls },
  }
  reuseEffects &&= environment.numericBase.program.canRebaseEchoStats
  const participant = {
    ...previous,
    runtime,
    slot: { ...previous.slot, local: cloneSlotLuo(runtime.state) },
  }
  const graph = {
    ...environment.graph,
    participants: { ...environment.graph.participants, [slotId]: participant },
  }
  return {
    ...environment,
    graph,
    numericBase: reuseEffects
      ? rebaseNumericTeamEchoStats(environment.numericBase, runtime, makeParticipantBasePool(graph, participant))
      : getNumericCombatTeam({ graph, targetSlotId: slotId, enemy: environment.enemy }),
    ...(reuseEffects ? {} : {
      catalogByResonator: {
        ...environment.catalogByResonator,
        [runtime.id]: makeRuntimeCat(runtime, environment.seedLookup[runtime.id]),
      },
      stateDefsByResonator: {
        ...environment.stateDefsByResonator,
        [runtime.id]: stateDefsByPath(
          listEquippedSourceStates(runtime, environment.seedLookup[runtime.id]), runtimeStatePathKey,
        ),
      },
    }),
    kernelMetrics: { scalarFeatures: 0 },
  }
}

// project initial candidate inputs without allocating an execution team, after the caller matched sources, set counts
// and initialized controls
export function echoCandidateTeammateReplayKey(
  environment: RunEnvironment,
  runtime: ResRuntime,
  internStructure: (structure: string) => number,
): string | null {
  const previous = environment.graph.participants[environment.prmrSlotId]
  if (!previous || previous.resonatorId !== runtime.id) return null
  const candidate = {
    ...previous.runtime,
    build: { ...previous.runtime.build, echoes: cloneEchoLoadout(runtime.build.echoes) },
    state: { ...previous.runtime.state, controls: runtime.state.controls },
  }
  return numericTeammateReplayKey(environment.numericBase, runtime.id, {
    pool: makeParticipantBasePool(environment.graph, { ...previous, runtime: candidate }),
  }, internStructure)
}

// create the initial execution state for one run, with inspection storage allocated only in inspection mode
function mkRotStt(
  environment: RunEnvironment,
  program: CompiledRotationPlan | null,
  inspect = false,
  options: {
    detail?: RunDetail
    includeSnapshots?: boolean
    captureEntries?: boolean
    captureNodeIds?: ReadonlySet<string>
    scoreAggregationType?: SkillAggType | null
  } = {},
): RotationExec {
  const captureEntries = options.captureEntries ?? true
  const scoreIds = captureEntries
    ? []
    : Object.values(environment.graph.participants).map((participant) => participant.resonatorId)
  const numericTeam = forkNumericTeam(environment.numericBase)
  beginNumericRotationTargets(numericTeam)
  // attribution is stored only in a captured run
  numericTeam.traceContributions = captureEntries
  if (captureEntries) primeNumericTraces(numericTeam)
  return {
    environment,
    program,
    overlay: {
      version: 0,
      runtimeVersion: 0,
      combatVersion: 0,
      rtPthsByRejq: {},
      routingPaths: {},
      enemyPaths: {},
      activeResonatorId: undefined,
      effectScalesByRuntimePath: {},
    },
    mutableOverlay: !captureEntries && !inspect,
    numericTeam,
    formulaRegisters: new Float64Array(ROT_FORMULA_STAT_DEFS.length),
    offTune: 0,
    tuneShifting: null,
    offTuneSeal: makeOffTuneSealState(),
    rslvRtCch: {},
    mtrlGrphVrsn: -1,
    mtrlGrph: null,
    dirtyGraphIds: new Set(),
    weight: 1,
    detail: options.detail ?? 'full',
    inspectSnapshots: options.includeSnapshots ?? false,
    nspcSnapshotCache: new WeakMap(),
    entries: [],
    captureEntries,
    captureNodeIds: options.captureNodeIds ?? null,
    scoreIds,
    scoreIndexById: Object.fromEntries(scoreIds.map((id, index) => [id, index])),
    scoreValues: captureEntries ? null : new Float64Array((scoreIds.length + 1) * 3),
    normalizedScoreValues: captureEntries ? null : new Float64Array((scoreIds.length + 1) * 3),
    scoreAggregationType: options.scoreAggregationType ?? null,
    damageScratch: new Float64Array(6),
    formulaFinalScratch: new Float64Array(NUMERIC_FINAL_CELL_COUNT),
    combatScratch: {},
    combatBaseByLane: environment.numericBase.program.laneIds.map(() => ({})),
    combatBaseRevisionByLane: new Int32Array(
      environment.numericBase.program.laneIds.length,
    ).fill(-1),
    activeEnemyCache: { version: -1, value: environment.enemy },
    onDamageInvocation: undefined,
    onDamageScore: undefined,
    onFeatureUse: undefined,
    allowedFeatureKeys: undefined,
    featureRunOrdinals: new Map(),
    nspcNtrs: inspect ? [] : null,
    actLoopRuns: {},
    actLoopRunqi: {},
    loopDivisor: 1,
    invocationGroup: { value: 0 },
    metrics: {
      numericForks: 1,
      numericCheckpoints: 0,
      objectOverlayCopies: 0,
      runtimeMaterializations: 0,
      graphMaterializations: 0,
      legacyConditionEvaluations: 0,
      scalarFeatures: 0,
      capturedEntries: 0,
    },
  }
}

// preparation removes display-only nodes; structural migration runs once during hydration or import
export function prepareRotationProgram(items: RotationNode[]): PreparedRotationProgram {
  const cached = preparedRotationProgramCache.get(items)
  if (cached) return cached
  const normalized = stripRotationNotes(items)
  const prepared = Object.freeze({
    items: Object.freeze(normalized),
    plan: compileRotationPlan(normalized),
    [preparedRotationProgramBrand]: true as const,
  })
  preparedRotationProgramCache.set(items, prepared)
  return prepared
}

const offTuneSealCache = new WeakMap<PreparedRotationProgram, Map<string, OffTuneSealPlan>>()
const offTuneCatalogIds = new WeakMap<object, number>()
let nextOffTuneCatalogId = 0
const offTuneFeatureOrder = new WeakMap<PreparedRotationProgram, Array<Extract<RotationNode, { type: 'feature' }>>>()

// expand the compiled structural order for literal repeats and loop passes, to find authored landing steps before the
// next break; cooldown advances at runtime
function appendOffTuneFeatureOrder(
  block: CompiledRotationBlock,
  plan: CompiledRotationPlan,
  out: Array<Extract<RotationNode, { type: 'feature' }>>,
): void {
  for (let index = 0; index < block.items.length; index += 1) {
    const item = block.items[index]!
    if (item.type === 'feature') {
      out.push(item)
      continue
    }
    if (item.type === 'repeat') {
      if (item.setup) {
        const setup = plan.blockByItems.get(item.setup)
        if (setup) appendOffTuneFeatureOrder(setup, plan, out)
      }
      const body = plan.blockByItems.get(item.items)
      const compiledTimes = block.numericOperandByIndex[index]
      const times = Number.isFinite(compiledTimes)
        ? Math.max(0, Math.floor(compiledTimes ?? 0))
        : 1
      if (body) {
        for (let run = 0; run < times; run += 1) {
          appendOffTuneFeatureOrder(body, plan, out)
        }
      }
      continue
    }
    if (item.type === 'uptime') {
      if (item.setup) {
        const setup = plan.blockByItems.get(item.setup)
        if (setup) appendOffTuneFeatureOrder(setup, plan, out)
      }
      const body = plan.blockByItems.get(item.items)
      if (body) appendOffTuneFeatureOrder(body, plan, out)
      continue
    }
    if (item.type !== 'loop' || item.kind !== 'start') continue

    const loop = block.loopsByIndex[index]
    if (!loop) continue
    for (const pass of loop.passBlocks) {
      appendOffTuneFeatureOrder(pass, plan, out)
    }
    if (loop.circular) {
      return
    }
    if (loop.endIndex != null) index = loop.endIndex
  }
}

// whether a feature node is the tune break that empties the gauge
function isTuneBreakFeat(
  environment: RunEnvironment,
  node: Extract<RotationNode, { type: 'feature' }>,
): boolean {
  const preferred = node.resonatorId
    ? environment.catalogByResonator[node.resonatorId]
    : undefined
  const catalogs = preferred
    ? [preferred, ...Object.values(environment.catalogByResonator)]
    : Object.values(environment.catalogByResonator)
  for (const catalog of catalogs) {
    const feature = catalog?.featuresById[node.featureId]
    if (!feature) continue
    return catalog.skillsById[feature.skillId]?.tab === 'tuneBreak'
  }
  return false
}

// the catalog names the feature that empties the gauge, so the plan is cached by that environment and the program,
// both stable across a search
function offTuneSealFor(
  environment: RunEnvironment,
  program: PreparedRotationProgram,
): OffTuneSealPlan {
  // candidate environments replace the record when a set changes, so cache by source catalog identity and lookup order,
  // which are stable
  const catalogs = Object.entries(environment.catalogByResonator).map(([id, catalog]) => {
    let key = offTuneCatalogIds.get(catalog)
    if (key === undefined) {
      key = ++nextOffTuneCatalogId
      offTuneCatalogIds.set(catalog, key)
    }
    return `${id}:${key}`
  }).join('|')
  let byCatalog = offTuneSealCache.get(program)
  if (!byCatalog) {
    byCatalog = new Map()
    offTuneSealCache.set(program, byCatalog)
  }
  const cached = byCatalog.get(catalogs)
  if (cached) return cached
  let executionOrder = offTuneFeatureOrder.get(program)
  if (!executionOrder) {
    executionOrder = []
    appendOffTuneFeatureOrder(program.plan.root, program.plan, executionOrder)
    offTuneFeatureOrder.set(program, executionOrder)
  }
  const sealPlan = executionOrder.length > 0
    ? planOffTuneSealOrder(executionOrder, (node) => isTuneBreakFeat(environment, node))
    : planOffTuneSeal(program.items, (node) => isTuneBreakFeat(environment, node))
  if (byCatalog.size >= 64) byCatalog.delete(byCatalog.keys().next().value!)
  byCatalog.set(catalogs, sealPlan)
  return sealPlan
}

// execute one prepared authored program; callers select the program, and preparation only normalizes the ast
export function executeRotationProgram(
  environment: RunEnvironment,
  program: PreparedRotationProgram,
  options: ProgramOpts = {},
): ProgramResult {
  const executionState = mkRotStt(environment, program.plan, options.inspect ?? false, {
      detail: options.detail,
      includeSnapshots: options.includeSnapshots,
      captureEntries: options.captureEntries,
      captureNodeIds: options.captureNodeIds,
    })
  executionState.offTuneSeal = makeOffTuneSealState(offTuneSealFor(environment, program))
  executionState.onDamageInvocation = options.onDamageInvocation
  executionState.onDamageScore = options.onDamageScore
  executionState.onFeatureUse = options.onFeatureUse
  executionState.onConditionUse = options.onConditionUse
  executionState.allowedFeatureKeys = options.allowedFeatureKeys
  const result = runRotTimes(
    executionState,
    program.items,
    options.fallbackResonatorId,
  )

  return {
    entries: result.entries,
    inspection: result.nspcNtrs ?? [],
    metrics: result.metrics,
  }
}

// execute the same compiled program without allocating feature rows, sub-hit arrays, effective-stat registers, or
// inspection data
export function executeRotationScore(
  environment: RunEnvironment,
  program: PreparedRotationProgram,
  options: {
    aggregationType?: SkillAggType
    onDamageInvocation?: ProgramOpts['onDamageInvocation']
    onDamageScore?: ProgramOpts['onDamageScore']
    onFeatureUse?: ProgramOpts['onFeatureUse']
    allowedFeatureKeys?: ProgramOpts['allowedFeatureKeys']
    // state changes and off-tune run for every allowed feature
    scoreResonatorIds?: ReadonlySet<string>
    damageMemo?: NumericDamageMemo
  } = {},
): NumericScore {
  const executionState = mkRotStt(environment, program.plan, false, {
    detail: 'summary',
    captureEntries: false,
    scoreAggregationType: options.aggregationType ?? null,
  })
  executionState.offTuneSeal = makeOffTuneSealState(offTuneSealFor(environment, program))
  executionState.onDamageInvocation = options.onDamageInvocation
  executionState.onDamageScore = options.onDamageScore
  executionState.onFeatureUse = options.onFeatureUse
  executionState.allowedFeatureKeys = options.allowedFeatureKeys
  executionState.scoreResonatorIds = options.scoreResonatorIds
  executionState.damageMemo = options.damageMemo
  const result = runRotTimes(executionState, program.items)
  const values = result.scoreValues ?? new Float64Array(0)
  const normalizedValues = result.normalizedScoreValues ?? new Float64Array(0)
  const resonators = result.scoreIds.map((id, index) => ({
    id,
    normal: values[(index + 1) * 3] ?? 0,
    crit: values[(index + 1) * 3 + 1] ?? 0,
    avg: values[(index + 1) * 3 + 2] ?? 0,
  }))
  const normalizedResonators = result.scoreIds.map((id, index) => ({
    id,
    normal: normalizedValues[(index + 1) * 3] ?? 0,
    crit: normalizedValues[(index + 1) * 3 + 1] ?? 0,
    avg: normalizedValues[(index + 1) * 3 + 2] ?? 0,
  }))
  return {
    total: {
      normal: values[0] ?? 0,
      crit: values[1] ?? 0,
      avg: values[2] ?? 0,
    },
    resonators,
    normalizedTotal: {
      normal: normalizedValues[0] ?? 0,
      crit: normalizedValues[1] ?? 0,
      avg: normalizedValues[2] ?? 0,
    },
    normalizedResonators,
    metrics: result.metrics,
  }
}

// shallow-clone execution state for a branch, with empty local rows, because setup and uptime branches merge their
// outputs into the parent afterwards
function cloneRotation(
  state: RotationExec,
  options: { shareNumericTeam?: boolean } = {},
): RotationExec {
  if (options.shareNumericTeam) state.metrics.numericCheckpoints += 1
  else state.metrics.numericForks += 1
  if (state.mutableOverlay) state.metrics.objectOverlayCopies += 1
  return {
    ...state,
    overlay: state.mutableOverlay ? cloneMutableOverlay(state.overlay) : state.overlay,
    numericTeam: options.shareNumericTeam ? state.numericTeam : forkNumericTeam(state.numericTeam),
    formulaRegisters: state.formulaRegisters.slice(),
    entries: [],
    scoreValues: state.scoreValues ? new Float64Array(state.scoreValues.length) : null,
    normalizedScoreValues: state.normalizedScoreValues
      ? new Float64Array(state.normalizedScoreValues.length)
      : null,
    nspcNtrs: state.nspcNtrs ? [] : null,
    actLoopRuns: { ...state.actLoopRuns },
    actLoopRunqi: { ...state.actLoopRunqi },
    dirtyGraphIds: new Set(state.dirtyGraphIds),
    activeEnemyCache: { ...state.activeEnemyCache },
    combatBaseByLane: state.combatBaseByLane.map(() => ({})),
    combatBaseRevisionByLane: new Int32Array(state.combatBaseRevisionByLane.length).fill(-1),
  }
}

function cloneNestedOverlay<T extends RotVrlyVl>(
  values: Record<string, Record<string, T>>,
): Record<string, Record<string, T>> {
  return Object.fromEntries(
    Object.entries(values).map(([ownerId, entries]) => [ownerId, { ...entries }]),
  )
}

function cloneMutableOverlay(overlay: RotVrlyStt): RotVrlyStt {
  return {
    ...overlay,
    rtPthsByRejq: cloneNestedOverlay(overlay.rtPthsByRejq),
    routingPaths: cloneNestedOverlay(overlay.routingPaths),
    enemyPaths: { ...overlay.enemyPaths },
    effectScalesByRuntimePath: cloneNestedOverlay(overlay.effectScalesByRuntimePath),
  }
}

function writeMutableNested<T extends RotVrlyVl>(
  values: Record<string, Record<string, T>>,
  ownerId: string,
  path: string,
  value: T,
): void {
  const owner = values[ownerId] ?? (values[ownerId] = {})
  owner[path] = value
}

function mergeNumericScore(state: RotationExec, scopedState: RotationExec): void {
  if (state.scoreValues && scopedState.scoreValues) {
    for (let index = 0; index < state.scoreValues.length; index += 1) {
      state.scoreValues[index] += scopedState.scoreValues[index] ?? 0
    }
  }
  if (state.normalizedScoreValues && scopedState.normalizedScoreValues) {
    for (let index = 0; index < state.normalizedScoreValues.length; index += 1) {
      state.normalizedScoreValues[index] += scopedState.normalizedScoreValues[index] ?? 0
    }
  }
}

function mkLoopDivisor(runCounts: Record<string, number>): number {
  let divisor = 1
  for (const runs of Object.values(runCounts)) {
    divisor *= Math.max(1, Math.floor(runs))
  }
  return divisor
}

function activeLoopDivisor(state: RotationExec): number {
  return state.loopDivisor
}

// accumulate one exact damage triple into both supported loop readings
function addNumericScore(
  state: RotationExec,
  scoreIndex: number,
  normal: number,
  crit: number,
  avg: number,
): void {
  const offset = (scoreIndex + 1) * 3
  const add = (values: Float64Array, scale: number): void => {
    values[0] += normal * scale
    values[1] += crit * scale
    values[2] += avg * scale
    values[offset] += normal * scale
    values[offset + 1] += crit * scale
    values[offset + 2] += avg * scale
  }
  if (state.scoreValues) add(state.scoreValues, 1)
  if (state.normalizedScoreValues) add(state.normalizedScoreValues, 1 / activeLoopDivisor(state))
}

// append the branch's rows one by one, because a repeat body in a many-pass loop can exceed the argument limit of
// `push`
function appendAll<T>(target: T[], source: readonly T[]): void {
  for (let index = 0; index < source.length; index += 1) {
    target.push(source[index]!)
  }
}

function mergeScopedRotRslt(
  state: RotationExec,
  scopedState: RotationExec,
): RotationExec {
  appendAll(state.entries, scopedState.entries)
  mergeNumericScore(state, scopedState)
  if (state.nspcNtrs && scopedState.nspcNtrs) {
    appendAll(state.nspcNtrs, scopedState.nspcNtrs)
  }
  state.offTune = scopedState.offTune
  state.tuneShifting = scopedState.tuneShifting
  state.offTuneSeal = scopedState.offTuneSeal

  return state
}

function diffFlatOverlay<T extends RotVrlyVl>(
  before: Record<string, T> | undefined,
  after: Record<string, T> | undefined,
): Record<string, T> {
  const changes: Record<string, T> = {}
  if (!after) {
    return changes
  }

  for (const [path, value] of Object.entries(after)) {
    if (!Object.is(before?.[path], value)) {
      changes[path] = value
    }
  }

  return changes
}

function diffNestedOverlay<T extends RotVrlyVl>(
  before: Record<string, Record<string, T>>,
  after: Record<string, Record<string, T>>,
): Record<string, Record<string, T>> {
  const changes: Record<string, Record<string, T>> = {}

  for (const [ownerId, values] of Object.entries(after)) {
    const ownerChanges = diffFlatOverlay(before[ownerId], values)
    if (Object.keys(ownerChanges).length > 0) {
      changes[ownerId] = ownerChanges
    }
  }

  return changes
}

function mergeNestedOverlay<T extends RotVrlyVl>(
  current: Record<string, Record<string, T>>,
  changes: Record<string, Record<string, T>>,
): Record<string, Record<string, T>> {
  let next = current

  for (const [ownerId, values] of Object.entries(changes)) {
    next = {
      ...next,
      [ownerId]: {
        ...(next[ownerId] ?? {}),
        ...values,
      },
    }
  }

  return next
}

// merge body-only state changes after restoring setup state, including route recipients and override precedence
function mergePtmBodyOverlay(
  state: RotationExec,
  setupState: RotationExec,
  resultState: RotationExec,
  routeChanges: ReturnType<typeof diffNumericRoutes>,
): RotationExec {
  const runtimeChanges = diffNestedOverlay(setupState.overlay.rtPthsByRejq, resultState.overlay.rtPthsByRejq)
  const routingChanges = diffNestedOverlay(setupState.overlay.routingPaths, resultState.overlay.routingPaths)
  const enemyChanges = diffFlatOverlay(setupState.overlay.enemyPaths, resultState.overlay.enemyPaths)
  const formulaRegisters = state.formulaRegisters.slice()
  let formulaChanged = false
  for (let index = 0; index < formulaRegisters.length; index += 1) {
    if (Object.is(setupState.formulaRegisters[index], resultState.formulaRegisters[index])) continue
    formulaRegisters[index] = resultState.formulaRegisters[index] ?? 0
    formulaChanged = true
  }
  const effectScaleChanges = diffNestedOverlay(
    setupState.overlay.effectScalesByRuntimePath,
    resultState.overlay.effectScalesByRuntimePath,
  )
  const activeChanged = !Object.is(setupState.overlay.activeResonatorId, resultState.overlay.activeResonatorId)
  const offTuneChanged = !Object.is(setupState.offTune, resultState.offTune)
  const tuneShiftingChanged = setupState.tuneShifting !== resultState.tuneShifting
  const offTuneSealChanged = setupState.offTuneSeal !== resultState.offTuneSeal
  const hasChanges =
    routeChanges.routes.length > 0 || routeChanges.rotationTargetMode !== null ||
    activeChanged ||
    offTuneChanged ||
    tuneShiftingChanged ||
    offTuneSealChanged ||
    Object.keys(runtimeChanges).length > 0 ||
    Object.keys(routingChanges).length > 0 ||
    Object.keys(enemyChanges).length > 0 ||
    formulaChanged ||
    Object.keys(effectScaleChanges).length > 0

  if (!hasChanges) {
    return state
  }

  const hasRuntimeChanges = Object.keys(runtimeChanges).length > 0
  const hasCombatChanges =
    activeChanged ||
    hasRuntimeChanges ||
    Object.keys(routingChanges).length > 0 ||
    Object.keys(enemyChanges).length > 0 ||
    Object.keys(effectScaleChanges).length > 0

  const numericTeam = state.mutableOverlay
    ? state.numericTeam
    : forkNumericTeam(state.numericTeam)
  if (activeChanged && resultState.overlay.activeResonatorId) {
    setNumericActiveLane(numericTeam, resultState.overlay.activeResonatorId)
  }
  for (const [resonatorId, changes] of Object.entries(runtimeChanges)) {
    for (const [path, value] of Object.entries(changes)) {
      writeNumericRuntime(numericTeam, resonatorId, path, value)
    }
  }
  for (const [path, value] of Object.entries(enemyChanges)) {
    writeNumericEnemy(numericTeam, path, value)
  }
  for (const [resonatorId, changes] of Object.entries(routingChanges)) {
    for (const [path, value] of Object.entries(changes)) {
      const prefix = 'selectedTargetsByOwnerKey.'
      if (path.startsWith(prefix)) {
        writeNumericRoute(
          numericTeam,
          resonatorId,
          path.slice(prefix.length),
          typeof value === 'string' ? value : null,
        )
      }
    }
  }
  for (const [resonatorId, changes] of Object.entries(effectScaleChanges)) {
    for (const [path, value] of Object.entries(changes)) {
      writeNumericEffectScale(numericTeam, resonatorId, path, value)
    }
  }
  const routesChanged = mergeNumericRoutes(numericTeam, routeChanges)

  if (state.mutableOverlay) {
    for (const [resonatorId, changes] of Object.entries(runtimeChanges)) {
      for (const [path, value] of Object.entries(changes)) {
        writeMutableNested(state.overlay.rtPthsByRejq, resonatorId, path, value)
      }
      state.dirtyGraphIds.add(resonatorId)
    }
    for (const [resonatorId, changes] of Object.entries(routingChanges)) {
      for (const [path, value] of Object.entries(changes)) {
        writeMutableNested(state.overlay.routingPaths, resonatorId, path, value)
      }
      state.dirtyGraphIds.add(resonatorId)
    }
    Object.assign(state.overlay.enemyPaths, enemyChanges)
    for (const [resonatorId, changes] of Object.entries(effectScaleChanges)) {
      for (const [path, value] of Object.entries(changes)) {
        writeMutableNested(state.overlay.effectScalesByRuntimePath, resonatorId, path, value)
      }
    }
    state.formulaRegisters = formulaRegisters
    state.offTune = resultState.offTune
    if (tuneShiftingChanged) state.tuneShifting = resultState.tuneShifting
    state.offTuneSeal = resultState.offTuneSeal
    state.overlay.version += 1
    state.overlay.runtimeVersion += hasRuntimeChanges ? 1 : 0
    state.overlay.combatVersion += hasCombatChanges || routesChanged ? 1 : 0
    if (activeChanged) state.overlay.activeResonatorId = resultState.overlay.activeResonatorId
    state.mtrlGrphVrsn = -1
    return state
  }

  return {
    ...state,
    numericTeam,
    formulaRegisters,
    offTune: resultState.offTune,
    tuneShifting: tuneShiftingChanged ? resultState.tuneShifting : state.tuneShifting,
    offTuneSeal: resultState.offTuneSeal,
    overlay: {
      ...state.overlay,
      version: state.overlay.version + 1,
      runtimeVersion: state.overlay.runtimeVersion + (hasRuntimeChanges ? 1 : 0),
      combatVersion: state.overlay.combatVersion + (hasCombatChanges || routesChanged ? 1 : 0),
      rtPthsByRejq: mergeNestedOverlay(state.overlay.rtPthsByRejq, runtimeChanges),
      routingPaths: mergeNestedOverlay(state.overlay.routingPaths, routingChanges),
      enemyPaths: {
        ...state.overlay.enemyPaths,
        ...enemyChanges,
      },
      activeResonatorId: activeChanged ? resultState.overlay.activeResonatorId : state.overlay.activeResonatorId,
      effectScalesByRuntimePath: mergeNestedOverlay(state.overlay.effectScalesByRuntimePath, effectScaleChanges),
    },
    mtrlGrphVrsn: -1,
    dirtyGraphIds: new Set([
      ...state.dirtyGraphIds,
      ...Object.keys(runtimeChanges),
      ...Object.keys(routingChanges),
    ]),
  }
}

function getPrmrRt(state: RotationExec): ResRuntime | null {
  return getRslvPartR(state, state.environment.prmrResId)
}

// active-targeted effects resolve through the combat graph; a rotation can move the active slot temporarily, without
// changing the saved team setup
function getActResId(state: RotationExec): string {
  return state.overlay.activeResonatorId ?? state.environment.initialActiveResId
}

function getActRt(state: RotationExec): ResRuntime | null {
  return getRslvPartR(state, getActResId(state)) ?? getPrmrRt(state)
}

function getRotFormula(state: RotationExec, key: RotFormulaStatKey): number {
  const value = state.formulaRegisters[ROT_FORMULA_INDEX.get(key) ?? -1]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function hasRotFormulaStats(state: RotationExec): boolean {
  const registers = state.formulaRegisters
  for (let index = 0; index < registers.length; index += 1) {
    const value = registers[index]!
    if (Number.isFinite(value) && value !== 0) return true
  }
  return false
}

function materializeFormulaStats(state: RotationExec): RotFormulaStats {
  const formula: RotFormulaStats = {}
  for (let index = 0; index < ROT_FORMULA_STAT_DEFS.length; index += 1) {
    const value = state.formulaRegisters[index] ?? 0
    if (value !== 0) formula[ROT_FORMULA_STAT_DEFS[index]!.key] = value
  }
  return formula
}

function isNegFfctArch(archetype: SkillDef['archetype']): boolean {
  return Boolean(getNegFfctCm(archetype))
}

function applyFormulaToFinalPlane(
  state: RotationExec,
  lane: number,
  skill: SkillDef,
  formula: RotFormulaStats,
): Float64Array {
  syncNumericTeam(state.numericTeam)
  const output = state.formulaFinalScratch
  const sourceOffset = lane * NUMERIC_FINAL_CELL_COUNT
  output.set(state.numericTeam.finals.subarray(sourceOffset, sourceOffset + NUMERIC_FINAL_CELL_COUNT))
  for (const { base, destination, percent, flat } of rotationCoreModifiers) {
    output[destination]! += output[base]! * ((formula[percent] ?? 0) / 100) + (formula[flat] ?? 0)
  }
  const add = (destination: number, key: RotFormulaStatKey) => { output[destination]! += formula[key] ?? 0 }
  for (const [destination, key] of rotationGlobalModifiers) add(destination, key)
  forEachRotationSkillModifier(skill, add)
  return output
}

// the resonator id for a node: the node override, then the explicit fallback, then the primary resonator
function resNodeResId(state: RotationExec, node: RotationNode, fallbackResId: string): string {
  return ('resonatorId' in node ? node.resonatorId : undefined) ?? fallbackResId ?? state.environment.prmrResId
}

// convenience accessor for the immutable base graph stored in the environment
function getBaseGraph(state: RotationExec): CombatGraph {
  return state.environment.graph
}

// read a plain object path from arbitrary data, such as overlay enemy paths
function readObjectPath(root: unknown, path: string): unknown {
  const parts = path.split('.').filter(Boolean)
  let cursor = root

  for (const part of parts) {
    if (!cursor || typeof cursor !== 'object') {
      return undefined
    }

    cursor = (cursor as Record<string, unknown>)[part]
  }

  return cursor
}

// whether a plain overlay record has any path, checked without building its entries
function hasOverlayPaths(record: Record<string, unknown>): boolean {
  for (const path in record) {
    if (Object.hasOwn(record, path)) return true
  }
  return false
}

// compute the currently active enemy by layering enemy overlay writes over the base enemy
function getActEnemy(state: RotationExec): EnemyProfile {
  if (!hasOverlayPaths(state.overlay.enemyPaths)) {
    return state.environment.enemy
  }
  if (state.activeEnemyCache.version === state.overlay.combatVersion) {
    return state.activeEnemyCache.value
  }
  const entries = Object.entries(state.overlay.enemyPaths)

  let nextEnemy = state.environment.enemy
  for (const [path, value] of entries) {
    nextEnemy = writeBjctPat(
      nextEnemy as unknown as Record<string, unknown>,
      path.split('.'),
      value,
    ) as unknown as EnemyProfile
  }
  state.activeEnemyCache = { version: state.overlay.combatVersion, value: nextEnemy }
  return nextEnemy
}

// path helpers for recognizing special enemy-directed writes
function isEnemySttsP(path: string): boolean {
  return path.replace(/^context\./, '').startsWith('enemy.status.')
}

function isEnemyCmbtP(path: string): boolean {
  return path.replace(/^context\./, '').startsWith('enemy.combat.')
}

function getEnemyPath(path: string): string {
  return path
    .replace(/^context\./, '')
    .replace(/^enemy\./, '')
}

// whether a resonator has any active overlay state
function hasVrlyForRe(state: RotationExec, resonatorId: string): boolean {
  return Boolean(
    state.overlay.rtPthsByRejq[resonatorId] ||
    state.overlay.routingPaths[resonatorId],
  )
}

// the current runtime of one participant after overlay writes, cached per overlay version
const teammateRuntimeOverlays = new WeakMap<ResRuntime, Map<string, ResRuntime>>()
// each base runtime's latest projection, with the ordered paths it was built from
const lastRuntimeProjection = new WeakMap<ResRuntime, { paths: string[]; values: unknown[]; runtime: ResRuntime }>()
// same keys in the same order with Object.is-equal primitive values, which produce the same projection and json key
function sameOverlayPaths(
  runtimePaths: Record<string, unknown>,
  last: { paths: string[]; values: unknown[] },
): boolean {
  let index = 0
  for (const path in runtimePaths) {
    if (!Object.hasOwn(runtimePaths, path)) continue
    if (last.paths[index] !== path || !Object.is(last.values[index], runtimePaths[path])) return false
    index += 1
  }
  return index === last.paths.length
}
function getRslvPartR(state: RotationExec, resonatorId: string): ResRuntime | null {
  const slotId = findCombatPart(getBaseGraph(state), resonatorId)
  if (!slotId) {
    return null
  }

  if (!hasVrlyForRe(state, resonatorId)) {
    return getBaseGraph(state).participants[slotId]?.runtime ?? null
  }

  const cached = state.rslvRtCch[resonatorId]
  if (cached?.version === state.overlay.runtimeVersion) {
    return cached.runtime
  }

  const baseRuntime = getBaseGraph(state).participants[slotId]?.runtime
  if (!baseRuntime) {
    return null
  }

  state.metrics.runtimeMaterializations += 1
  const runtimePaths = state.overlay.rtPthsByRejq[resonatorId] ?? {}
  // cache immutable projections of fixed teammates, whose authored states repeat for every candidate, independent of
  // the searched Echo stats
  const fixedTeammate = resonatorId !== state.environment.prmrResId
  // the version changes on any member's write; a member whose paths match its last projection reuses it, with the
  // teammate cache key built from it
  const last = lastRuntimeProjection.get(baseRuntime)
  let nextRuntime = last && sameOverlayPaths(runtimePaths, last) ? last.runtime : undefined
  if (!nextRuntime) {
    const signature = fixedTeammate ? JSON.stringify(runtimePaths) : ''
    let byOverlay = fixedTeammate ? teammateRuntimeOverlays.get(baseRuntime) : undefined
    nextRuntime = byOverlay?.get(signature)
    if (!nextRuntime) {
      nextRuntime = writeRtPaths(baseRuntime, runtimePaths)
      if (fixedTeammate) {
        if (!byOverlay) teammateRuntimeOverlays.set(baseRuntime, byOverlay = new Map())
        if (byOverlay.size >= 512) byOverlay.delete(byOverlay.keys().next().value!)
        byOverlay.set(signature, nextRuntime)
      }
    }
    lastRuntimeProjection.set(baseRuntime, { paths: Object.keys(runtimePaths), values: Object.values(runtimePaths), runtime: nextRuntime })
  }

  state.rslvRtCch[resonatorId] = {
    version: state.overlay.runtimeVersion,
    runtime: nextRuntime,
  }

  return nextRuntime
}

const resolvedRuntimeMapCache = new WeakMap<
  RotationExec,
  { runtimeVersion: number; combatVersion: number; runtimesById: Record<string, ResRuntime> }
>()

function getRslvRtLkp(state: RotationExec): Record<string, ResRuntime> {
  const cached = resolvedRuntimeMapCache.get(state)
  if (
    cached?.runtimeVersion === state.overlay.runtimeVersion
    && cached.combatVersion === state.overlay.combatVersion
  ) return cached.runtimesById

  const runtimesById = Object.fromEntries(
    Object.values(getBaseGraph(state).participants).flatMap((participant) => {
      const runtime = getRslvPartR(state, participant.resonatorId)
      return runtime ? [[participant.resonatorId, runtime]] : []
    }),
  )
  resolvedRuntimeMapCache.set(state, {
    runtimeVersion: state.overlay.runtimeVersion,
    combatVersion: state.overlay.combatVersion,
    runtimesById,
  })
  return runtimesById
}

// apply routing overlay paths to a cloned routing object, separate from the runtime overlay because routing is slot
// state
function applyRtngVrl(
  state: RotationExec,
  resonatorId: string,
  baseRouting: ReturnType<typeof cloneSlotRml>,
): ReturnType<typeof cloneSlotRml> {
  const routingPaths = state.overlay.routingPaths[resonatorId] ?? {}
  let nextRouting = baseRouting

  for (const [path, value] of Object.entries(routingPaths)) {
    nextRouting = writeBjctPat(
      nextRouting as unknown as Record<string, unknown>,
      path.split('.'),
      value,
    ) as unknown as ReturnType<typeof cloneSlotRml>
  }
  return { ...nextRouting, selectedTargetsByOwnerKey: {
    ...nextRouting.selectedTargetsByOwnerKey, ...numericOtherTargets(state.numericTeam, resonatorId),
  } }
}

// materialize a full graph only for requested inspector snapshots; calculation and score execution skip it
function getMatGrph(state: RotationExec): CombatGraph {
  if (state.overlay.combatVersion === 0) {
    return getBaseGraph(state)
  }

  if (state.mtrlGrphVrsn === state.overlay.combatVersion && state.mtrlGrph) {
    return state.mtrlGrph
  }

  const baseGraph = getBaseGraph(state)
  state.metrics.graphMaterializations += 1
  const activeSlotId = findCombatPart(baseGraph, getActResId(state)) ?? baseGraph.activeSlotId
  const previousGraph = state.mtrlGrph
  const graphSource = previousGraph ?? baseGraph
  const nextGraph: CombatGraph = {
    ...graphSource,
    activeSlotId,
    effectScalesByRuntimePath: state.overlay.effectScalesByRuntimePath,
    participants: {
      ...graphSource.participants,
    },
  }

  for (const baseParticipant of Object.values(baseGraph.participants)) {
    const source = graphSource.participants[baseParticipant.slotId] ?? baseParticipant
    const pinned = numericOtherTargets(state.numericTeam, baseParticipant.resonatorId)
    const routeChanged = Object.entries(pinned).some(([key, target]) => source.slot.routing.selectedTargetsByOwnerKey[key] !== target)
    if (
      !routeChanged && (previousGraph
        ? !state.dirtyGraphIds.has(baseParticipant.resonatorId)
        : !hasVrlyForRe(state, baseParticipant.resonatorId))
    ) {
      continue
    }

    const rslvRt = getRslvPartR(state, baseParticipant.resonatorId)
    if (!rslvRt) {
      continue
    }

    const participant = graphSource.participants[baseParticipant.slotId] ?? baseParticipant

    const nextPart = {
      ...participant,
      slot: {
        ...participant.slot,
        local: cloneSlotLuo(rslvRt.state),
        routing: applyRtngVrl(
          state,
          participant.resonatorId,
          cloneSlotRml(participant.slot.routing),
        ),
      },
      runtime: rslvRt,
      snapshots: {
        ...participant.snapshots,
      },
    }

    nextGraph.participants[participant.slotId] = nextPart
    rbldCmbtPart(nextGraph, participant.slotId)
  }

  state.mtrlGrphVrsn = state.overlay.combatVersion
  state.mtrlGrph = nextGraph
  state.dirtyGraphIds.clear()
  return nextGraph
}

// overlay path objects only gain keys (in place or by copy), so a true result is valid for the object's lifetime, and
// a false one while its key count is unchanged
const projectionByWrites = new WeakMap<object, { count: number; value: boolean }>()
function writesNeedProjection(runtimeWrites: Record<string, unknown>): boolean {
  const cached = projectionByWrites.get(runtimeWrites)
  if (cached?.value) return true
  const paths = Object.keys(runtimeWrites)
  if (cached && cached.count === paths.length) return false
  const value = paths.some((path) => (
    path.startsWith('runtime.base.')
    || path.startsWith('runtime.build.')
    || path.startsWith('runtime.state.manualBuffs.skill')
  ))
  projectionByWrites.set(runtimeWrites, { count: paths.length, value })
  return value
}

function getPart(state: RotationExec, resonatorId: string): RotPartStt | null {
  const slotId = findCombatPart(getBaseGraph(state), resonatorId)
  if (!slotId) {
    return null
  }

  const graph = getBaseGraph(state)
  const participant = graph.participants[slotId]
  const seed = state.environment.seedLookup[resonatorId] ?? getResSeedBy(resonatorId)
  if (!participant || !seed) {
    return null
  }

  const runtimeWrites = state.overlay.rtPthsByRejq[resonatorId]
  const needsProjection = runtimeWrites && writesNeedProjection(runtimeWrites)

  return {
    seed,
    runtime: needsProjection ? getRslvPartR(state, resonatorId) ?? participant.runtime : participant.runtime,
    lane: state.numericTeam.program.laneById[resonatorId] ?? -1,
  }
}

// resolve only the runtime/seed pair, because conditions, loop gates and authored state writes read no calculated
// combat stats, and an effect graph is expensive
function getPartRt(state: RotationExec, resonatorId: string): RotPartRt | null {
  const slotId = findCombatPart(getBaseGraph(state), resonatorId)
  if (!slotId) return null

  const runtime = getRslvPartR(state, resonatorId)
  const seed = state.environment.seedLookup[resonatorId] ?? getResSeedBy(resonatorId)
  return runtime && seed ? { runtime, seed } : null
}

// write one overlay path (enemy, runtime or routing) into state and invalidate the caches that depend on it
function writeRotVrly(
  state: RotationExec,
  resonatorId: string,
  path: string,
  value: RotVrlyVl,
): RotationExec {
  const nrmlPath = path.replace(/^runtime\./, '')
  const formulaKey = getRotFormulaStatKey(path)

  if (formulaKey) {
    const nextValue = typeof value === 'number' && Number.isFinite(value) ? value : 0
    if (Object.is(getRotFormula(state, formulaKey), nextValue)) return state

    state.formulaRegisters[ROT_FORMULA_INDEX.get(formulaKey) ?? -1] = nextValue
    if (state.mutableOverlay) {
      state.overlay.version += 1
      return state
    }
    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
      },
    }
  }

  if (nrmlPath === 'rotation.activeResonatorId') {
    const activeResonatorId =
      typeof value === 'string' && findCombatPart(getBaseGraph(state), value)
        ? value
        : state.environment.prmrResId
    const revision = state.numericTeam.revision
    setNumericActiveLane(state.numericTeam, activeResonatorId)
    if (getActResId(state) === activeResonatorId && state.numericTeam.revision === revision) return state

    if (state.mutableOverlay) {
      state.overlay.version += 1
      state.overlay.combatVersion += 1
      state.overlay.activeResonatorId = activeResonatorId
      state.mtrlGrphVrsn = -1
      return state
    }

    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        combatVersion: state.overlay.combatVersion + 1,
        activeResonatorId,
      },
      mtrlGrphVrsn: -1,
    }
  }

  if (nrmlPath === UNISON_BOON_TEAM_PATH) {
    const runtimePath = UNISON_BOON_RUNTIME_PATH
    const primaryRuntime = getPrmrRt(state)
    if (primaryRuntime && Object.is(readRtPath(primaryRuntime, runtimePath), value)) return state
    const nextRtPthsBy = { ...state.overlay.rtPthsByRejq }
    const changedIds: string[] = []
    for (const participant of Object.values(getBaseGraph(state).participants)) {
      const id = participant.resonatorId
      nextRtPthsBy[id] = { ...(nextRtPthsBy[id] ?? {}), [runtimePath]: value }
      writeNumericRuntime(state.numericTeam, id, runtimePath, value)
      changedIds.push(id)
    }
    if (state.mutableOverlay) {
      for (const id of changedIds) {
        writeMutableNested(state.overlay.rtPthsByRejq, id, runtimePath, value)
        state.dirtyGraphIds.add(id)
      }
      state.overlay.version += 1
      state.overlay.runtimeVersion += 1
      state.overlay.combatVersion += 1
      state.rslvRtCch = {}
      state.mtrlGrphVrsn = -1
      return state
    }
    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        runtimeVersion: state.overlay.runtimeVersion + 1,
        combatVersion: state.overlay.combatVersion + 1,
        rtPthsByRejq: nextRtPthsBy,
      },
      rslvRtCch: {},
      mtrlGrphVrsn: -1,
      dirtyGraphIds: new Set([...state.dirtyGraphIds, ...changedIds]),
    }
  }

  if (isEnemySttsP(path)) {
    if (Object.is(readObjectPath(getActEnemy(state), getEnemyPath(path)), value)) return state
    const enemyPath = getEnemyPath(path)
    writeNumericEnemy(state.numericTeam, enemyPath, value)
    if (state.mutableOverlay) {
      state.overlay.version += 1
      state.overlay.combatVersion += 1
      state.overlay.enemyPaths[enemyPath] = value
      state.mtrlGrphVrsn = -1
      return state
    }
    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        combatVersion: state.overlay.combatVersion + 1,
        enemyPaths: {
          ...state.overlay.enemyPaths,
          [enemyPath]: value,
        },
      },
      mtrlGrphVrsn: -1,
    }
  }

  if (isEnemyCmbtP(path)) {
    // mirror enemy combat writes onto every participant's runtime.state.combat, which combat-dependent formulas read
    const enemyCmbtPat = getEnemyPath(path)
    const runtimePath = `runtime.state.${enemyCmbtPat}`
    const primaryRuntime = getPrmrRt(state)
    if (primaryRuntime && Object.is(readRtPath(primaryRuntime, runtimePath), value)) return state
    const nextRtPthsBy = { ...state.overlay.rtPthsByRejq }
    const writesByResonator: Record<string, RotVrlyVl> = {}

    for (const participant of Object.values(getBaseGraph(state).participants)) {
      nextRtPthsBy[participant.resonatorId] = {
        ...(nextRtPthsBy[participant.resonatorId] ?? {}),
        [runtimePath]: value,
      }
      writesByResonator[participant.resonatorId] = value
    }

    const nextRuntimeVersion = state.overlay.runtimeVersion + 1
    for (const resonatorId of Object.keys(writesByResonator)) {
      writeNumericRuntime(state.numericTeam, resonatorId, runtimePath, value)
    }

    if (state.mutableOverlay) {
      for (const resonatorId of Object.keys(writesByResonator)) {
        writeMutableNested(state.overlay.rtPthsByRejq, resonatorId, runtimePath, value)
        state.dirtyGraphIds.add(resonatorId)
      }
      state.overlay.version += 1
      state.overlay.runtimeVersion += 1
      state.overlay.combatVersion += 1
      state.rslvRtCch = {}
      state.mtrlGrphVrsn = -1
      return state
    }

    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        runtimeVersion: nextRuntimeVersion,
        combatVersion: state.overlay.combatVersion + 1,
        rtPthsByRejq: nextRtPthsBy,
      },
      rslvRtCch: {},
      mtrlGrphVrsn: -1,
      dirtyGraphIds: new Set([
        ...state.dirtyGraphIds,
        ...Object.keys(writesByResonator),
      ]),
    }
  }

  const writesRuntime =
    nrmlPath.startsWith('state.controls.') ||
    nrmlPath.startsWith('state.manualBuffs.') ||
    nrmlPath.startsWith('state.combat.') ||
    nrmlPath.startsWith('base.') ||
    nrmlPath.startsWith('build.weapon.') ||
    nrmlPath.startsWith('build.echoes.')

  if (writesRuntime) {
    const runtimePath = `runtime.${nrmlPath}`
    const currentRegister = readNumericRuntime(state.numericTeam, resonatorId, runtimePath)
    if (currentRegister.found && Object.is(currentRegister.value, value)) return state
    const nextRuntimeVersion = state.overlay.runtimeVersion + 1
    writeNumericRuntime(state.numericTeam, resonatorId, runtimePath, value)
    if (state.mutableOverlay) {
      writeMutableNested(state.overlay.rtPthsByRejq, resonatorId, runtimePath, value)
      state.overlay.version += 1
      state.overlay.runtimeVersion = nextRuntimeVersion
      state.overlay.combatVersion += 1
      state.rslvRtCch = {}
      state.mtrlGrphVrsn = -1
      state.dirtyGraphIds.add(resonatorId)
      return state
    }
    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        runtimeVersion: nextRuntimeVersion,
        combatVersion: state.overlay.combatVersion + 1,
        rtPthsByRejq: {
          ...state.overlay.rtPthsByRejq,
          [resonatorId]: {
            ...(state.overlay.rtPthsByRejq[resonatorId] ?? {}),
            [runtimePath]: value,
          },
        },
      },
      rslvRtCch: {},
      mtrlGrphVrsn: -1,
      dirtyGraphIds: new Set(state.dirtyGraphIds).add(resonatorId),
    }
  }

  if (nrmlPath.startsWith('routing.selectedTargetsByOwnerKey.')) {
    const ownerKey = nrmlPath.slice('routing.selectedTargetsByOwnerKey.'.length)
    writeNumericRoute(
      state.numericTeam,
      resonatorId,
      ownerKey,
      typeof value === 'string' ? value : null,
    )
    const routingPath = nrmlPath.replace(/^routing\./, '')
    if (state.mutableOverlay) {
      writeMutableNested(state.overlay.routingPaths, resonatorId, routingPath, value)
      state.overlay.version += 1
      state.overlay.combatVersion += 1
      state.mtrlGrphVrsn = -1
      state.dirtyGraphIds.add(resonatorId)
      return state
    }
    return {
      ...state,
      overlay: {
        ...state.overlay,
        version: state.overlay.version + 1,
        combatVersion: state.overlay.combatVersion + 1,
        routingPaths: {
          ...state.overlay.routingPaths,
          [resonatorId]: {
            ...(state.overlay.routingPaths[resonatorId] ?? {}),
            [routingPath]: value,
          },
        },
      },
      mtrlGrphVrsn: -1,
      dirtyGraphIds: new Set(state.dirtyGraphIds).add(resonatorId),
    }
  }

  throw new Error(`Unsupported rotation runtime change path: ${path}`)
}

interface NumericStateBounds {
  min?: number
  max?: number
}

function boundsForStateDefinition(
  state: RotationExec,
  definition: SourceState | undefined,
  resonatorId: string,
  resolvedParticipant?: RotPartRt,
): NumericStateBounds | null {
  if (!definition || (definition.kind !== 'stack' && definition.kind !== 'number')) {
    return null
  }

  const min = definition.kind === 'stack' ? definition.min ?? 0 : definition.min
  if (!definition.maxWhen?.length) {
    return {
      min,
      max: definition.max,
    }
  }

  const participant = resolvedParticipant ?? getPartRt(state, resonatorId)
  if (!participant) {
    return null
  }

  const activeRuntime = getActResId(state) === resonatorId
    ? participant.runtime
    : getActRt(state) ?? participant.runtime
  return {
    min,
    max: getSrcNumMax(
      participant.runtime,
      participant.runtime,
      definition,
      activeRuntime,
    ),
  }
}

function enemyChangeBounds(
  state: RotationExec,
  path: string,
  resonatorId: string,
): NumericStateBounds | null {
  const enemyPath = getEnemyPath(path)
  const primaryRuntime = getPrmrRt(state)

  if (primaryRuntime && enemyPath === 'status.tuneStrain') {
    return {
      min: 0,
      max: getTuneStrainMaxForTeam(primaryRuntime, getActEnemy(state)),
    }
  }

  if (primaryRuntime && enemyPath.startsWith('combat.')) {
    const key = enemyPath.slice('combat.'.length)
    const negativeEffect = negEffectsFor(primaryRuntime, getRslvRtLkp(state))
      .find((entry) => entry.key === key)
    if (negativeEffect) {
      return {
        min: 0,
        max: negativeEffect.max,
      }
    }
  }

  return boundsForStateDefinition(
    state,
    state.environment.enemyStateDefs[enemyStatePathKey(path)],
    resonatorId,
  )
}

// apply the state definition's boolean, integer, range, or select constraints to an authored write
function clampAuthoredStateValue(
  state: RotationExec,
  path: string,
  resonatorId: string,
  value: string | number | boolean,
  resolvedParticipant?: RotPartRt,
): string | number | boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return value
  }

  const bounds = path === UNISON_BOON_TEAM_PATH
    ? {
        min: 0,
        max: unisonBoonMaxForRuntimes(Object.values(getBaseGraph(state).participants).map(
          (participant) => getPartRt(state, participant.resonatorId)?.runtime ?? participant.runtime,
        )),
      }
    : isEnemySttsP(path) || isEnemyCmbtP(path)
    ? enemyChangeBounds(state, path, resonatorId)
    : boundsForStateDefinition(
        state,
        state.environment.stateDefsByResonator[resonatorId]?.[runtimeStatePathKey(path)],
        resonatorId,
        resolvedParticipant,
      )

  if (!bounds) {
    return value
  }

  const aboveMin = bounds.min == null ? value : Math.max(value, bounds.min)
  return bounds.max == null ? aboveMin : Math.min(aboveMin, bounds.max)
}

// evaluate one runtime change (set, toggle or add) and apply it to the overlay state
function applyRtChng(
  state: RotationExec,
  change: RtChng,
  fallbackResId: string,
): RotationExec {
  return applyRtWrite(
    state,
    change.type,
    change.path,
    change.value,
    change.resonatorId ?? fallbackResId,
  )
}

// normalize authored paths and values before updating the runtime overlay and its numeric mirrors
function applyRtWrite(
  state: RotationExec,
  type: RtChng['type'],
  path: string,
  value: string | number | boolean | undefined,
  tgtResId: string,
): RotationExec {
  const formulaKey = getRotFormulaStatKey(path)

  if (formulaKey) {
    const nextValue =
      type === 'add'
        ? getRotFormula(state, formulaKey) + Number(value ?? 0)
        : type === 'toggle'
          ? Number(value ?? true)
          : Number(value)

    return writeRotVrly(
      state,
      tgtResId,
      path,
      Number.isFinite(nextValue) ? nextValue : 0,
    )
  }

  if (path === UNISON_BOON_TEAM_PATH) {
    const primaryRuntime = getPrmrRt(state)
    const current = Number(primaryRuntime
      ? readRtPath(primaryRuntime, UNISON_BOON_RUNTIME_PATH)
      : 0)
    const nextValue = type === 'add'
      ? (Number.isFinite(current) ? current : 0) + Number(value ?? 0)
      : type === 'toggle' ? value ?? true : value as string | number | boolean
    return writeRotVrly(state, tgtResId, path, clampAuthoredStateValue(state, path, tgtResId, nextValue))
  }

  if (isEnemySttsP(path) || isEnemyCmbtP(path)) {
    let nextValue: string | number | boolean

    if (type === 'set') {
      nextValue = value as string | number | boolean
    } else if (type === 'toggle') {
      nextValue = value ?? true
    } else {
      const prmrRt = getPrmrRt(state)
      const current = isEnemySttsP(path)
        ? Number(readObjectPath(getActEnemy(state), getEnemyPath(path)))
        : prmrRt
          ? Number(readRtPath(prmrRt, `runtime.state.${getEnemyPath(path)}`))
          : 0
      nextValue = (Number.isFinite(current) ? current : 0) + Number(value ?? 0)
    }

    nextValue = clampAuthoredStateValue(state, path, tgtResId, nextValue)
    return writeRotVrly(state, tgtResId, path, nextValue)
  }

  const lane = state.numericTeam.program.laneById[tgtResId]
  if (lane === undefined) {
    return state
  }

  let nextValue: string | number | boolean
  if (type === 'set') {
    nextValue = value as string | number | boolean
  } else if (type === 'toggle') {
    nextValue = value ?? true
  } else {
    const numeric = readNumericRuntime(state.numericTeam, tgtResId, path)
    const fallbackRuntime = numeric.found ? null : getPartRt(state, tgtResId)?.runtime
    const current = Number(numeric.found
      ? numeric.value
      : fallbackRuntime
        ? readRtPath(fallbackRuntime, path)
        : 0)
    nextValue = (Number.isFinite(current) ? current : 0) + Number(value ?? 0)
  }

  nextValue = normalizeRotationSelect(state.environment.stateDefsByResonator[tgtResId]?.[runtimeStatePathKey(path)], nextValue)
  nextValue = clampAuthoredStateValue(
    state,
    path,
    tgtResId,
    nextValue,
    undefined,
  )
  return writeRotVrly(state, tgtResId, path, nextValue)
}

// whether a runtime change targets the combat key of a negative-effect stack count, which the node-level stack
// override then leaves unchanged
function chngTrgtNegF(
  change: RtChng,
  combatKey: string,
  changedResonatorId: string,
  featureResonatorId: string,
): boolean {
  const nrmlPath = change.path.replace(/^runtime\./, '')

  return (nrmlPath === `state.combat.${combatKey}` && changedResonatorId === featureResonatorId) ||
    (isEnemyCmbtP(change.path) && getEnemyPath(change.path) === `combat.${combatKey}`)
}

// read an object path from enemy overlay state
function readPathValue(value: unknown, path: string): unknown {
  let cursor = value

  for (const key of path.split('.').filter(Boolean)) {
    if (!cursor || typeof cursor !== 'object') {
      return undefined
    }

    cursor = (cursor as Record<string, unknown>)[key]
  }

  return cursor
}

function scaleRtChng(
  state: RotationExec,
  change: RtChng,
  fallbackResId: string,
  scale: number | undefined,
): RtChng | null {
  if (scale === undefined || scale === 1) {
    return change
  }

  const boundedScale = Math.max(0, Math.min(1, scale))
  if (boundedScale <= 0) {
    return null
  }

  if (shldScaleRtFfctPath(change.path)) {
    return change
  }

  if (change.type === 'toggle') {
    return change
  }

  if (change.type === 'add') {
    return {
      ...change,
      value: change.value * boundedScale,
    }
  }

  if (typeof change.value !== 'number') {
    return change
  }

  if (!Number.isFinite(change.value)) {
    return null
  }

  const currentValue = Number(readRtChngVl(state, change, fallbackResId))
  const currentNumber = Number.isFinite(currentValue) ? currentValue : 0

  return {
    ...change,
    value: currentNumber + (change.value - currentNumber) * boundedScale,
  }
}

function getRuntimeEffectScalePath(path: string): string | null {
  const nrmlPath = path.replace(/^runtime\./, '')
  if (
    nrmlPath.startsWith('state.controls.') ||
    nrmlPath.startsWith('state.manualBuffs.') ||
    nrmlPath.startsWith('state.combat.') ||
    nrmlPath.startsWith('base.') ||
    nrmlPath.startsWith('build.weapon.') ||
    nrmlPath.startsWith('build.echoes.')
  ) {
    return nrmlPath
  }

  return null
}

function shldScaleRtFfctPath(path: string): boolean {
  return path.replace(/^runtime\./, '').startsWith('state.controls.')
}

function withRtEffectScale(
  state: RotationExec,
  resonatorId: string,
  path: string,
  scale: number | undefined,
): RotationExec {
  if (scale === undefined || scale >= 1) {
    return state
  }

  const runtimePath = getRuntimeEffectScalePath(path)
  if (!runtimePath) {
    return state
  }

  const boundedScale = Math.max(0, Math.min(1, scale))
  if (boundedScale <= 0) {
    return state
  }
  const currentScale = state.overlay.effectScalesByRuntimePath[resonatorId]?.[runtimePath] ?? 1
  const nextScale = Math.min(currentScale, boundedScale)
  if (Object.is(currentScale, nextScale)) return state
  writeNumericEffectScale(state.numericTeam, resonatorId, runtimePath, nextScale)

  if (state.mutableOverlay) {
    writeMutableNested(
      state.overlay.effectScalesByRuntimePath,
      resonatorId,
      runtimePath,
      nextScale,
    )
    state.overlay.version += 1
    state.overlay.combatVersion += 1
    state.mtrlGrphVrsn = -1
    return state
  }

  return {
    ...state,
    overlay: {
      ...state.overlay,
      version: state.overlay.version + 1,
      combatVersion: state.overlay.combatVersion + 1,
      effectScalesByRuntimePath: {
        ...state.overlay.effectScalesByRuntimePath,
        [resonatorId]: {
          ...(state.overlay.effectScalesByRuntimePath[resonatorId] ?? {}),
          [runtimePath]: nextScale,
        },
      },
    },
    mtrlGrphVrsn: -1,
  }
}

// the current value at a runtime change's path after overlays; inspection mode reads the value a condition node
// changed here
function readRtChngVl(
  state: RotationExec,
  change: RtChng,
  fallbackResId: string,
): string | number | boolean | undefined {
  const formulaKey = getRotFormulaStatKey(change.path)
  if (formulaKey) {
    return getRotFormula(state, formulaKey)
  }

  if (change.path.replace(/^runtime\./, '') === 'rotation.activeResonatorId') {
    return getActResId(state)
  }

  if (isEnemySttsP(change.path)) {
    return readPathValue(getActEnemy(state), getEnemyPath(change.path)) as string | number | boolean | undefined
  }

  if (isEnemyCmbtP(change.path)) {
    const prmrRt = getPrmrRt(state)
    return prmrRt
      ? readRtPath(prmrRt, `runtime.state.${getEnemyPath(change.path)}`) as string | number | boolean | undefined
      : undefined
  }

  if (change.path === UNISON_BOON_TEAM_PATH) {
    const primaryRuntime = getPrmrRt(state)
    return primaryRuntime
      ? readRtPath(primaryRuntime, UNISON_BOON_RUNTIME_PATH) as string | number | boolean | undefined
      : undefined
  }

  const tgtResId = change.resonatorId ?? fallbackResId
  const numeric = readNumericRuntime(state.numericTeam, tgtResId, change.path)
  if (numeric.found) return numeric.value
  const participant = getPartRt(state, tgtResId)
  if (!participant) {
    return undefined
  }

  return readRtPath(participant.runtime, change.path) as string | number | boolean | undefined
}

// resolve a RotationValue to a number, in order of priority:
// 1. explicit override argument
// 2. raw numeric literal
// 3. formula evaluation through the effect evaluator
function evalRotVl(
  value: RotVl,
  runtime: ResRuntime,
  source: FeatDef['source'],
  override?: number,
  actRt: ResRuntime = runtime,
  tgtRt: ResRuntime = runtime,
  enemy?: EnemyProfile,
): number {
  if (typeof override === 'number' && Number.isFinite(override)) {
    return override
  }

  if (typeof value === 'number') {
    return value
  }

  return evalForm(value, buildScope(runtime, source, actRt, tgtRt, enemy))
}

// lookup helpers against the prepared runtime catalog
function resolveRotationSkill(
    state: RotationExec,
    participant: RotPartStt,
    skill: SkillDef,
): SkillDef {
  const runtimesById = getRslvRtLkp(state)
  // the member's runtime from the resolved lookup, with the participant's own as the fallback
  const runtime = runtimesById[participant.seed.id] ?? participant.runtime
  const evaluate = (condition: NonNullable<SkillDef['visibleWhen']>) => {
    const numeric = evaluateNumericCondition(state.numericTeam, participant.lane, condition)
    if (numeric !== undefined) return numeric
    state.metrics.legacyConditionEvaluations += 1
    return evalCond(condition, buildScope(runtime, {
        type: 'resonator',
        id: participant.seed.id,
      }))
  }
  let resolved = resolveSkill(runtime, skill, evaluate, runtimesById)
  if (resolved.tuneShifting?.some((application) => application.when)) {
    resolved = { ...resolved, tuneShifting: resolved.tuneShifting.filter((application) =>
      !application.when || evaluate(application.when)) }
  }
  return prepareNumericSkill(
    state.numericTeam,
    participant.lane,
    resolved,
  )
}

// resolve the participant that has a feature, checking the preferred resonator first and then every participant
function findFeatOwn(
  state: RotationExec,
  featureId: string,
  prfrResId: string,
): { participant: RotPartStt; feature: FeatDef } | null {
  const preferred = getPart(state, prfrResId)
  if (preferred) {
    const feature = state.environment.catalogByResonator[prfrResId]?.featuresById[featureId]
    if (feature) {
      return { participant: preferred, feature }
    }
  }

  for (const resonatorId of Object.keys(state.environment.catalogByResonator)) {
    const feature = state.environment.catalogByResonator[resonatorId]?.featuresById[featureId]
    // a Sonata attack requires its wearer's set, so losing the set skips the authored attack, also when another teammate
    // wears the same set
    if (feature?.source.type === 'echoSet' && resonatorId !== prfrResId) continue
    const participant = feature ? getPart(state, resonatorId) : null
    if (feature && participant) {
      return { participant, feature }
    }
  }

  return null
}

// authored nodes are immutable during a run, so each is normalized once into a stable array that the compiled-block
// lookups can key on
const normalizedFeatures = new WeakMap<Extract<RotationNode, { type: 'feature' }>, Extract<RotationNode, { type: 'feature' }>>()
function normalizedFeature(node: Extract<RotationNode, { type: 'feature' }>): Extract<RotationNode, { type: 'feature' }> {
  let normalized = normalizedFeatures.get(node)
  if (!normalized) normalizedFeatures.set(node, normalized = normalizeFeatureAttachments(node))
  return normalized
}

interface AppliedRotWrite {
  change: RtChng
  // the runtime that received the write after feature-condition fallback
  resonatorId: string
}

// one authored entry's cooldown treatment, shared by its attached hit rows
interface FeatOffTuneSeal {
  resolved: boolean
  reset: boolean
  sealed: boolean
  afterBreak: boolean
  resume: 'mark' | 'default' | null
  breakShifting?: TuneShifting | null
}

interface RunFeatOptions {
  // multiplies this feature's authored multiplier, so a parent's multiplier scales each attached child feature as a
  // repeat multiplies its body
  multiplierScale?: number
  // child attachment runs exclude nested attachments
  asAttachment?: boolean
  // writes applied by the parent's local attachment scope, which an attached negative-effect feature reads to choose
  // whether its own fixed stack value applies
  preAppliedWrites?: AppliedRotWrite[]
  // intern-table feature id from the compiled instruction stream
  compiledFeatureId?: string
  // parent entry treatment inherited by attached hits without advancing it
  offTuneSeal?: FeatOffTuneSeal
}

// execute attached conditions before the parent and child features in one overlay scope; child damage uses both
// multipliers, and the overlay writes are discarded after the scope
function runFeatNode(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'feature' }>,
  fallbackResId: string,
  options: RunFeatOptions = {},
): RotationExec {
  let occurrenceKey = ''
  if (state.onDamageScore || state.onFeatureUse || state.allowedFeatureKeys) {
    const ordinal = state.featureRunOrdinals.get(node.id) ?? 0
    state.featureRunOrdinals.set(node.id, ordinal + 1)
    occurrenceKey = `${node.id}|${ordinal}`
    if (state.allowedFeatureKeys && !state.allowedFeatureKeys.has(occurrenceKey)) {
      return ppndNspcEnt(state, { nodeId: node.id, nodeType: node.type, executed: false })
    }
  }
  const multiplierScale = options.multiplierScale ?? 1
  const asAttachment = options.asAttachment === true

  const normalized = asAttachment
    ? stripFeatureAttachments(node)
    : normalizedFeature(node)
  const ownResId = resNodeResId(state, normalized, fallbackResId)

  const attachedConditions = asAttachment ? [] : (normalized.attached?.conditions ?? [])
  const attachedFeatures = asAttachment
    ? []
    : (normalized.attached?.features ?? []).filter(
      (feature): feature is RotFeatureNode => feature.type === 'feature',
    )
  const preAppliedWrites: AppliedRotWrite[] = [...(options.preAppliedWrites ?? [])]
  const offTuneSeal: FeatOffTuneSeal = options.offTuneSeal ?? {
    resolved: false,
    reset: false,
    sealed: false,
    afterBreak: false,
    resume: null,
  }

  // an attachment opens one local group: catalog follow-up writes by the parent or a child are visible to later
  // siblings in the group, and discarded before the next top-level authored node
  const hasAttachments = attachedConditions.length > 0 || attachedFeatures.length > 0
  const numericCheckpoint = hasAttachments ? checkpointNumericTeam(state.numericTeam) : null
  const scopedBase = hasAttachments
    ? cloneRotation(state, { shareNumericTeam: true })
    : state
  let local = scopedBase

  const attachedConditionBlock = local.program?.blockByItems.get(attachedConditions)
  for (let attachedIndex = 0; attachedIndex < attachedConditions.length; attachedIndex += 1) {
    const condition = attachedConditions[attachedIndex]!
    const runItem = condition
    if (!shldRunRotNo(runItem)) {
      local = ppndNspcEnt(local, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: false,
      })
      continue
    }
    if (runItem.type === 'condition') {
      // the negative-effect path reads only writes in this local overlay, so a disabled or run-gated condition leaves a
      // feature's explicit stack value in place
      const conditionResonatorId = resNodeResId(local, runItem, ownResId)
      preAppliedWrites.push(...runItem.changes.map((change) => ({
        change,
        resonatorId: change.resonatorId ?? conditionResonatorId,
      })))
      local = runCondNode(
        local,
        runItem,
        ownResId,
        undefined,
        attachedConditionBlock,
        attachedIndex,
      )
    }
  }

  const parentMultiplier = (normalized.multiplier ?? 1) * multiplierScale

  const bodyNode: RotFeatureNode = {
    ...normalized,
    attached: undefined,
    changes: undefined,
    multiplier: parentMultiplier,
  }

  local = runFeatBody(
    local,
    bodyNode,
    ownResId,
    preAppliedWrites,
    options.compiledFeatureId,
    offTuneSeal,
    occurrenceKey,
    asAttachment,
  )

  if (!asAttachment) {
    for (const child of attachedFeatures) {
      const runItem = child
      if (!shldRunRotNo(runItem)) {
        local = ppndNspcEnt(local, {
          nodeId: runItem.id,
          nodeType: runItem.type,
          executed: false,
        })
        continue
      }
      if (runItem.type !== 'feature') {
        continue
      }
      local = runFeatNode(local, runItem, ownResId, {
        multiplierScale: parentMultiplier,
        asAttachment: true,
        preAppliedWrites,
        offTuneSeal,
      })
    }
  }

  if (scopedBase !== state) {
    if (numericCheckpoint) rollbackNumericTeam(numericCheckpoint)
    return mergeScopedRotRslt(state, local)
  }
  return local
}

// damage path for a single feature with no attachment handling
function runFeatBody(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'feature' }>,
  fallbackResId: string,
  // writes applied to `state` by attached conditions
  preAppliedWrites: AppliedRotWrite[] = [],
  compiledFeatureId?: string,
  entryOffTuneSeal?: FeatOffTuneSeal,
  occurrenceKey = '',
  asAttachment = false,
): RotationExec {
  const ownResId = resNodeResId(state, node, fallbackResId)
  const lclFeatStt = state
  const runtimesById = getRslvRtLkp(lclFeatStt)

  const featureData = findFeatOwn(lclFeatStt, compiledFeatureId ?? node.featureId, ownResId)
  if (!featureData) {
    return ppndNspcEnt(lclFeatStt, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const { participant, feature } = featureData

  const nodeState = { enabled: node.enabled ?? true, multiplier: node.multiplier ?? 1 }
  if (!nodeState.enabled) {
    return ppndNspcEnt(lclFeatStt, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const skill = lclFeatStt.environment.catalogByResonator[participant.seed.id]?.skillsById[feature.skillId]
  if (!skill) {
    return ppndNspcEnt(lclFeatStt, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  // a save without a response id identifies automatic responses by the skill and its parent break
  if (asAttachment && skill.archetype === 'tuneRupture' && skill.triggeredBy === 'teamTuneBreak'
    && (node.automaticTuneResponse ?? entryOffTuneSeal?.reset)
    && entryOffTuneSeal?.breakShifting !== 'rupture') {
    return ppndNspcEnt(lclFeatStt, { nodeId: node.id, nodeType: node.type, executed: false })
  }

  const skillResult = resolveRotationSkill(lclFeatStt, participant, skill)
  // capture this trace before preparing another team skill, because the kernel reuses one scratch trace list
  const captureCurrentNode = !lclFeatStt.captureNodeIds || lclFeatStt.captureNodeIds.has(node.id)
  const skillScalarWrites = captureCurrentNode && lclFeatStt.numericTeam.skillScalarTrace.length > 0
    ? lclFeatStt.numericTeam.skillScalarTrace.slice()
    : EMPTY_SCALAR_WRITES

  if (skillResult.visible === false) {
    return ppndNspcEnt(lclFeatStt, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  lclFeatStt.onFeatureUse?.(occurrenceKey)

  const ftrdSkll = slcSkllForFe(skillResult, feature)
  const isTuneBreak = ftrdSkll.tab === 'tuneBreak'
  const shifting = ftrdSkll.tuneShifting?.[0]
  if (isTuneBreak) {
    if (entryOffTuneSeal && !asAttachment) entryOffTuneSeal.breakShifting = lclFeatStt.tuneShifting
    lclFeatStt.tuneShifting = null
  } else if (shifting && nodeState.multiplier > 0 && ftrdSkll.multiplier > 0) {
    lclFeatStt.tuneShifting = shifting.kind
  }
  const hasFormulaStats = hasRotFormulaStats(lclFeatStt)
  const formulaStats = hasFormulaStats ? materializeFormulaStats(lclFeatStt) : undefined
  const formulaSkill = formulaStats
    ? applyFormulaToSkill(ftrdSkll, formulaStats)
    : ftrdSkll
  const flatScoreOnly = !lclFeatStt.captureEntries && !lclFeatStt.nspcNtrs
    && Boolean(lclFeatStt.scoreValues)
  // the scalar kernel takes the node multiplier as a numeric operand, so the score-only path clones neither the skill
  // nor its hits
  const scaledSkill = flatScoreOnly
    ? formulaSkill
    : scaleSkill(formulaSkill, nodeState.multiplier)
  if (participant.lane < 0) return lclFeatStt
  const formulaFinalPlane = formulaStats
    ? applyFormulaToFinalPlane(lclFeatStt, participant.lane, scaledSkill, formulaStats)
    : null
  const enemy = getActEnemy(lclFeatStt)
  const maxOffTune = getEnemyMaxOffTune(enemy.class)
  const effectiveStatsBase = captureCurrentNode && (lclFeatStt.captureEntries || lclFeatStt.nspcNtrs)
    ? resolveNumericEffectiveStats(
      lclFeatStt.numericTeam,
      participant.lane,
      formulaFinalPlane ?? lclFeatStt.numericTeam.finals,
      scaledSkill,
      enemy,
    )
    : undefined
  const finalPlane = formulaFinalPlane ?? lclFeatStt.numericTeam.finals
  const finalOffset = formulaFinalPlane ? 0 : participant.lane * NUMERIC_FINAL_CELL_COUNT
  const buildupRate = Math.max(
    0,
    finalPlane[finalOffset + finalTopCell('offTuneBuildupRate')] ?? 1,
  )
  const offTuneBefore = lclFeatStt.offTune
  const offTuneReset = entryOffTuneSeal?.resolved
    ? entryOffTuneSeal.reset
    : isTuneBreak
  let offTuneSealed = entryOffTuneSeal?.sealed ?? false
  let offTuneAfterBreak = entryOffTuneSeal?.afterBreak ?? false
  let offTuneResume = entryOffTuneSeal?.resume ?? null

  if (!entryOffTuneSeal?.resolved) {
    if (offTuneReset) {
      lclFeatStt.offTuneSeal = startOffTuneSeal(lclFeatStt.offTuneSeal, node.id)
    } else {
      const step = stepOffTuneSeal(lclFeatStt.offTuneSeal, node)
      lclFeatStt.offTuneSeal = step.state
      offTuneSealed = step.sealed
      offTuneAfterBreak = step.afterBreak
      offTuneResume = step.resume
    }
    if (entryOffTuneSeal) {
      entryOffTuneSeal.resolved = true
      entryOffTuneSeal.reset = offTuneReset
      entryOffTuneSeal.sealed = offTuneSealed
      entryOffTuneSeal.afterBreak = offTuneAfterBreak
      entryOffTuneSeal.resume = offTuneResume
    }
  }
  // the target's off-tune immunity suppresses this feature's buildup
  lclFeatStt.offTune = offTuneReset
    ? 0
    : offTuneSealed
      ? lclFeatStt.offTune
      : lclFeatStt.offTune + (
        resolvedOffTune(scaledSkill, formulaStats) * buildupRate
        + (scaledSkill.directOffTune ?? 0)
      ) * nodeState.multiplier
  const effectiveStats = effectiveStatsBase
    ? {
      ...effectiveStatsBase,
      offTune: formatOffTune(lclFeatStt.offTune, maxOffTune),
      offTuneTrace: traceOffTune(
        scaledSkill,
        skillScalarWrites,
        listMnlSclrWrites(scaledSkill, participant.runtime.state.manualBuffs, OFF_TUNE_SCALARS),
        listMnlTopStatWrites(participant.runtime.state.manualBuffs, OFF_TUNE_RATE_STATS),
        lclFeatStt.numericTeam.buildupRateTrace[participant.lane] ?? EMPTY_RATE_WRITES,
        (lane) => laneName(lclFeatStt, lane),
        participant.seed.name || participant.seed.id,
        formulaStats,
        buildupRate,
        maxOffTune,
        nodeState.multiplier,
        offTuneBefore,
        lclFeatStt.offTune,
        offTuneReset,
        offTuneSealed,
        offTuneAfterBreak,
        offTuneResume,
      ),
    }
    : undefined

  // omit the damage arithmetic of teammates, whose damage and healing totals are not read here, and apply their feature
  // effects and off-tune transition above
  if (flatScoreOnly && lclFeatStt.scoreResonatorIds
    && !lclFeatStt.scoreResonatorIds.has(participant.seed.id)
    && !lclFeatStt.onDamageInvocation) return lclFeatStt

  // negative-effect skills depend on the stack count in combat state:
  // - explicit node stack override
  // - attached condition writes that modify stack state
  // - multi-instance repeated evaluation with stack decay
  const negFfctCmbtK = getNegFfctCm(scaledSkill.archetype)
  const stckFxd = scaledSkill.stackMode === 'fixedMax'
  const hasTtchNegFf = negFfctCmbtK
    ? preAppliedWrites.some(({ change, resonatorId }) =>
      chngTrgtNegF(change, negFfctCmbtK, resonatorId, participant.seed.id))
    : false

  const negFfctStckV =
    !hasTtchNegFf &&
    typeof node.negativeEffectStacks === 'number' &&
    Number.isFinite(node.negativeEffectStacks)
      ? Math.max(0, Math.floor(node.negativeEffectStacks))
      : null

  const negFfctNstn =
    typeof node.negativeEffectInstances === 'number' && Number.isFinite(node.negativeEffectInstances)
      ? Math.max(1, Math.floor(node.negativeEffectInstances))
      : 1

  const negFfctStblW =
    typeof node.negativeEffectStableWidth === 'number' && Number.isFinite(node.negativeEffectStableWidth)
      ? Math.max(1, Math.floor(node.negativeEffectStableWidth))
      : 1

  // everything below reads derived stats, directly or through the kernel
  syncNumericTeam(lclFeatStt.numericTeam)
  const numericRevision = lclFeatStt.numericTeam.revision
  const cachedCombat = lclFeatStt.combatBaseByLane[participant.lane]
    ?? (lclFeatStt.combatBaseByLane[participant.lane] = {})
  const baseCmbtStt = lclFeatStt.combatBaseRevisionByLane[participant.lane] === numericRevision
    ? cachedCombat
    : materializeNumericCombat(
      lclFeatStt.numericTeam,
      participant.lane,
      participant.runtime.state.combat,
      cachedCombat,
    ) as DamageCombatState
  lclFeatStt.combatBaseRevisionByLane[participant.lane] = numericRevision
  const invocationGroup = lclFeatStt.invocationGroup.value
  lclFeatStt.invocationGroup.value += 1
  const eventPrefix = lclFeatStt.onDamageScore
    ? `${occurrenceKey}|`
    : ''
  let eventOrdinal = 0
  const emitInvocation = (combat: DamageCombatState): void => {
    lclFeatStt.onDamageInvocation?.({
      resonatorId: participant.seed.id,
      lane: participant.lane,
      group: invocationGroup,
      suppressWhenEmpty: Boolean(negFfctCmbtK),
      skill: formulaSkill,
      runtime: participant.runtime,
      enemy,
      level: participant.runtime.base.level,
      combat,
      finalPlane: formulaFinalPlane ?? lclFeatStt.numericTeam.finals,
      finalOffset: formulaFinalPlane ? 0 : participant.lane * NUMERIC_FINAL_CELL_COUNT,
      nodeMultiplier: nodeState.multiplier,
      weight: lclFeatStt.weight,
      loopDivisor: activeLoopDivisor(lclFeatStt),
      immunityAll: lclFeatStt.numericTeam.immunityAll[participant.lane] ?? 0,
      immunityElements: lclFeatStt.numericTeam.immunityElements[participant.lane] ?? 0,
      immunitySkillTypes: lclFeatStt.numericTeam.immunitySkillTypes[participant.lane] ?? 0,
      immunityNegative: lclFeatStt.numericTeam.immunityNegative[participant.lane] ?? 0,
    })
  }

  // score and captured execution use the same numeric kernel: score mode writes three supplied scalars, and capture
  // mode returns per-hit rows with objects for inspector metadata
  if (flatScoreOnly && lclFeatStt.scoreValues) {
    lclFeatStt.environment.kernelMetrics.scalarFeatures += 1
    lclFeatStt.metrics.scalarFeatures += 1
    const scratch = lclFeatStt.damageScratch
    scratch[0] = 0
    scratch[1] = 0
    scratch[2] = 0
    const scoreInto = (
      offset: number,
      combat: DamageCombatState,
    ): void => {
      emitInvocation(combat)
      if (lclFeatStt.damageMemo) {
        lclFeatStt.damageMemo.score(
          `${occurrenceKey}|${eventOrdinal}`, { values: scratch, offset },
          lclFeatStt.numericTeam, participant.lane,
          formulaFinalPlane ?? lclFeatStt.numericTeam.finals,
          scaledSkill, enemy, participant.runtime.base.level, combat, nodeState.multiplier,
        )
      } else if (formulaFinalPlane) {
        calcNumericPlaneSkillDamageScoreInto(
          { values: scratch, offset },
          lclFeatStt.numericTeam,
          participant.lane,
          formulaFinalPlane,
          scaledSkill,
          enemy,
          participant.runtime.base.level,
          combat,
          nodeState.multiplier,
        )
      } else {
        calcPackedSkillDamageScoreInto(
          { values: scratch, offset },
          lclFeatStt.numericTeam,
          participant.lane,
          scaledSkill,
          enemy,
          participant.runtime.base.level,
          combat,
          nodeState.multiplier,
        )
      }
      if (lclFeatStt.onDamageScore && scaledSkill.aggregationType === 'damage') {
        lclFeatStt.onDamageScore(
          `${eventPrefix}${eventOrdinal++}`,
          participant.seed.id,
          (scratch[offset + 2] ?? 0) * lclFeatStt.weight,
        )
      }
    }

    if (negFfctCmbtK) {
      const startStacks = stckFxd
        ? scaledSkill.stackMax ?? getNegFfctEn(participant.runtime, negFfctCmbtK, runtimesById)?.max
          ?? Math.max(0, Math.floor(baseCmbtStt[negFfctCmbtK] ?? 0))
        : negFfctStckV ?? Math.max(0, Math.floor(baseCmbtStt[negFfctCmbtK] ?? 0))
      const combatScratch = lclFeatStt.combatScratch
      for (const key of Object.keys(combatScratch)) {
        delete (combatScratch as Record<string, unknown>)[key]
      }
      Object.assign(combatScratch, baseCmbtStt)

      if (stckFxd) {
        combatScratch[negFfctCmbtK] = startStacks
        scoreInto(0, combatScratch)
      } else {
        let evaluated = false
        for (let instance = 0; instance < negFfctNstn; instance += 1) {
          const stackValue = startStacks - Math.floor(instance / negFfctStblW)
          if (stackValue <= 0) break
          combatScratch[negFfctCmbtK] = stackValue
          scoreInto(3, combatScratch)
          scratch[0] += scratch[3]
          scratch[1] += scratch[4]
          scratch[2] += scratch[5]
          evaluated = true
        }

        if (!evaluated) {
          combatScratch[negFfctCmbtK] = 0
          scoreInto(0, combatScratch)
        }
      }
    } else {
      scoreInto(0, baseCmbtStt)
    }

    // skip empty negative-effect states, which have no rows
    if (negFfctCmbtK && scratch[2] <= 0) {
      return lclFeatStt
    }

    const scoreIndex = lclFeatStt.scoreIndexById[participant.seed.id]
    if (
      scoreIndex !== undefined
      && (
        !lclFeatStt.scoreAggregationType
        || scaledSkill.aggregationType === lclFeatStt.scoreAggregationType
      )
    ) {
      const weight = lclFeatStt.weight
      const normal = scratch[0] * weight
      const crit = scratch[1] * weight
      const avg = scratch[2] * weight
      addNumericScore(lclFeatStt, scoreIndex, normal, crit, avg)
    }

    return lclFeatStt
  }

  const damageOptions = dmgOptionsFor(lclFeatStt.detail)
  const calcDetailed = (combat: DamageCombatState) => {
    emitInvocation(combat)
    return formulaFinalPlane
      ? calcNumericPlaneSkillDamage(
        lclFeatStt.numericTeam,
        participant.lane,
        formulaFinalPlane,
        scaledSkill,
        enemy,
        participant.runtime.base.level,
        combat,
        damageOptions,
      )
      : calcNumericSkillDamage(
        lclFeatStt.numericTeam,
        participant.lane,
        scaledSkill,
        enemy,
        participant.runtime.base.level,
        combat,
        damageOptions,
      )
  }

  const wghtRslt = scaleResult(
    negFfctCmbtK
      ? (() => {
        const startStacks = stckFxd
          ? scaledSkill.stackMax ?? getNegFfctEn(participant.runtime, negFfctCmbtK, runtimesById)?.max ?? Math.max(0, Math.floor(baseCmbtStt[negFfctCmbtK] ?? 0))
          : negFfctStckV ?? Math.max(0, Math.floor(baseCmbtStt[negFfctCmbtK] ?? 0))
        const stackSeries = stckFxd
          ? [startStacks]
          : mkNegFfctStc(
            startStacks,
            negFfctNstn,
            negFfctStblW,
          )

        if (stackSeries.length === 0) {
          return calcDetailed({
            ...baseCmbtStt,
            [negFfctCmbtK]: 0,
          })
        }

        return stackSeries.reduce<DamageResult | null>((total, stackValue) => {
          const nextResult = calcDetailed({
            ...baseCmbtStt,
            [negFfctCmbtK]: stackValue,
          })

          return total ? mrgDmgRslts(total, nextResult) : nextResult
        }, null) ?? calcDetailed(baseCmbtStt)
      })()
      : calcDetailed(baseCmbtStt),
    state.weight,
  )

  if (!shldNcldFeat(scaledSkill, wghtRslt)) {
    return ppndNspcEnt(lclFeatStt, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const scoreIndex = lclFeatStt.scoreIndexById[participant.seed.id]
  if (
    lclFeatStt.scoreValues
    && scoreIndex !== undefined
    && (
      !lclFeatStt.scoreAggregationType
      || scaledSkill.aggregationType === lclFeatStt.scoreAggregationType
    )
  ) {
    addNumericScore(lclFeatStt, scoreIndex, wghtRslt.normal, wghtRslt.crit, wghtRslt.avg)
  }

  if (lclFeatStt.captureEntries && (!lclFeatStt.captureNodeIds || lclFeatStt.captureNodeIds.has(node.id))) {
    lclFeatStt.metrics.capturedEntries += 1
    lclFeatStt.entries.push({
      id: `${node.id}:${feature.id}`,
      nodeId: node.id,
      resonatorId: participant.seed.id,
      resonatorName: participant.seed.name,
      feature,
      skill: scaledSkill,
      archetype: scaledSkill.archetype,
      aggregationType: scaledSkill.aggregationType,
      multiplier: nodeState.multiplier,
      weight: state.weight,
      normal: wghtRslt.normal,
      crit: wghtRslt.crit,
      avg: wghtRslt.avg,
      subHits: wghtRslt.subHits,
      effectiveStats,
      ...(Object.keys(lclFeatStt.actLoopRuns).length > 0 ? { loopRuns: { ...lclFeatStt.actLoopRuns } } : {}),
      ...(Object.keys(lclFeatStt.actLoopRunqi).length > 0 ? { loopRunCounts: { ...lclFeatStt.actLoopRunqi } } : {}),
    })
  }

  const nspcStt = ppndNspcEnt(lclFeatStt, {
    nodeId: node.id,
    nodeType: node.type,
    executed: true,
    value: {
      kind: 'feature',
      resonatorId: participant.seed.id,
      normal: wghtRslt.normal,
      crit: wghtRslt.crit,
      avg: wghtRslt.avg,
      ggrgType: scaledSkill.aggregationType,
      effectiveStats,
    },
  })

  return nspcStt
}

// execute a condition node by applying all runtime changes; shouldRunRotationNode checks its condition before this
// call
function runCondNode(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'condition' }>,
  fallbackResId: string,
  changeScale?: number,
  compiledBlock?: CompiledRotationBlock,
  nodeIndex = -1,
): RotationExec {
  if (state.onConditionUse) state.onConditionUse(node, resonatorId => {
    const lane = state.numericTeam.program.laneById[resonatorId]
    return lane === undefined ? undefined : materializeNumericLane(state.numericTeam, lane).finalStats
  })
  const scpResId = resNodeResId(state, node, fallbackResId)
  if (state.numericTeam.program.laneById[scpResId] === undefined) {
    return ppndNspcEnt(state, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  let nextState = state
  let prmrChng: RtChng | undefined
  let prmrBefore: string | number | boolean | undefined
  const compiledStart = compiledBlock && nodeIndex >= 0
    ? compiledBlock.writeStartByIndex[nodeIndex] ?? -1
    : -1
  const compiledCount = compiledBlock && nodeIndex >= 0
    ? compiledBlock.writeCountByIndex[nodeIndex] ?? 0
    : 0
  if (changeScale === undefined && compiledBlock && compiledStart >= 0) {
    for (let offset = 0; offset < compiledCount; offset += 1) {
      const cursor = compiledStart + offset
      const path = state.program?.runtimePaths[compiledBlock.writePathIndexes[cursor] ?? -1]
      if (!path) continue
      const resonatorIndex = compiledBlock.writeResonatorIndexes[cursor] ?? -1
      const resonatorId = resonatorIndex >= 0
        ? state.program?.resonatorIds[resonatorIndex] ?? scpResId
        : scpResId
      const valueKind = compiledBlock.writeValueKinds[cursor] ?? ROT_VALUE_DEFAULT
      const value = valueKind === ROT_VALUE_NUMBER
        ? compiledBlock.writeNumericValues[cursor]
        : valueKind === ROT_VALUE_BOOLEAN
          ? compiledBlock.writeNumericValues[cursor] !== 0
          : valueKind === ROT_VALUE_STRING
            ? state.program?.stringValues[compiledBlock.writeStringIndexes[cursor] ?? -1]
            : undefined
      const writeOpcode = compiledBlock.writeOpcodes[cursor]
      const type = writeOpcode === ROT_WRITE_ADD
        ? 'add'
        : writeOpcode === ROT_WRITE_TOGGLE
          ? 'toggle'
          : 'set'
      if (!prmrChng && state.nspcNtrs) {
        prmrChng = { type, path, resonatorId, value } as RtChng
        prmrBefore = readRtChngVl(nextState, prmrChng, scpResId)
      }
      nextState = applyRtWrite(nextState, type, path, value, resonatorId)
    }
  } else for (const change of node.changes) {
    const scaleByEffect = changeScale !== undefined && shldScaleRtFfctPath(change.path)
    const scaledChange = scaleRtChng(nextState, change, scpResId, changeScale)
    if (!scaledChange) {
      continue
    }

    if (!prmrChng) {
      prmrChng = scaledChange
      prmrBefore = nextState.nspcNtrs
        ? readRtChngVl(nextState, scaledChange, scpResId)
        : undefined
    }
    nextState = applyRtChng(nextState, scaledChange, scpResId)
    if (
      changeScale !== undefined &&
      (
        scaleByEffect ||
        scaledChange.type === 'toggle' ||
        (scaledChange.type === 'set' && typeof scaledChange.value !== 'number')
      )
    ) {
      nextState = withRtEffectScale(
        nextState,
        scaledChange.resonatorId ?? scpResId,
        scaledChange.path,
        changeScale,
      )
    }
  }

  return ppndNspcEnt(nextState, {
    nodeId: node.id,
    nodeType: node.type,
    executed: true,
    ...(prmrChng
      ? {
        value: {
          kind: 'condition',
          path: prmrChng.path,
          ...(prmrBefore !== undefined ? { before: prmrBefore } : {}),
          value: readRtChngVl(nextState, prmrChng, scpResId),
        } as const,
      }
      : {}),
  })
}

// execute a repeat node by running its child items several times
function runRptNode(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'repeat' }>,
  fallbackResId: string,
  compiledTimes?: number,
): RotationExec {
  const scpResId = resNodeResId(state, node, fallbackResId)
  const participant = getPartRt(state, scpResId)
  const rotRt = getPrmrRt(state)
  const actRt = getActRt(state) ?? rotRt
  if (!participant || !rotRt || !actRt) {
    return ppndNspcEnt(state, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const times = Math.max(
    0,
    Math.floor(
      evalRotVl(
        node.times,
        participant.runtime,
        { type: 'resonator', id: participant.seed.id },
        compiledTimes,
        actRt,
        participant.runtime,
        getActEnemy(state),
      ),
    ),
  )

  const hasSetup = Boolean(node.setup?.length)
  const ratio = !hasSetup || node.ratio === undefined
    ? 1
    : Math.max(
      0,
      Math.min(
        1,
        evalRotVl(
          node.ratio,
          participant.runtime,
          { type: 'resonator', id: participant.seed.id },
          undefined,
          rotRt,
          participant.runtime,
          getActEnemy(state),
        ),
      ),
    )

  // the canonical block applies repeat, uptime and setup to one body; a repeat without the optional attributes uses the
  // direct repeat path
  if (hasSetup) {
    const numericCheckpoint = checkpointNumericTeam(state.numericTeam)
    let branchState = cloneRotation(state, { shareNumericTeam: true })
    branchState = runStpTms(branchState, node.setup, scpResId, ratio)
    // capture routes after setup; only body changes are merged back into the parent branch
    const setupRoutes = snapshotNumericRoutes(branchState.numericTeam)
    const setupState = branchState.mutableOverlay
      ? {
        ...branchState,
        overlay: cloneMutableOverlay(branchState.overlay),
        formulaRegisters: branchState.formulaRegisters.slice(),
      }
      : branchState
    branchState = {
      ...branchState,
      weight: state.weight,
      entries: [],
      scoreValues: branchState.scoreValues ? new Float64Array(branchState.scoreValues.length) : null,
      normalizedScoreValues: branchState.normalizedScoreValues
        ? new Float64Array(branchState.normalizedScoreValues.length)
        : null,
    }
    for (let index = 0; index < times; index += 1) {
      branchState = runRotTimes(branchState, node.items, scpResId)
    }
    appendAll(state.entries, branchState.entries)
    mergeNumericScore(state, branchState)
    if (state.nspcNtrs && branchState.nspcNtrs) appendAll(state.nspcNtrs, branchState.nspcNtrs)
    const routeChanges = diffNumericRoutes(setupRoutes, branchState.numericTeam)
    rollbackNumericTeam(numericCheckpoint)
    const nextState = mergePtmBodyOverlay(state, setupState, branchState, routeChanges)
    return ppndNspcEnt(nextState, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
      value: { kind: 'repeat', times },
    })
  }

  let nextState = state
  for (let index = 0; index < times; index += 1) {
    nextState = runRotTimes(nextState, node.items, scpResId)
  }

  return ppndNspcEnt(nextState, {
    nodeId: node.id,
    nodeType: node.type,
    executed: true,
    value: {
      kind: 'repeat',
      times,
    },
  })
}

// run the setup list of an uptime node before its body, mutating overlay state; a setup-only call ignores branch
// entries and returns the resulting state
function runStpTms(
  state: RotationExec,
  items: RotationNode[] | undefined,
  fallbackResId: string,
  changeScale?: number,
): RotationExec {
  if (!items?.length) {
    return state
  }

  let nextState = state
  const compiledBlock = state.program?.blockByItems.get(items)

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!
    if (item.type === 'note') {
      continue
    }
    const runItem = item
    if (!shldRunRotNo(runItem, compiledBlock?.flagsByIndex[index])) {
      nextState = ppndNspcEnt(nextState, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: false,
      })
      continue
    }

    if (runItem.type === 'loop') {
      nextState = ppndNspcEnt(nextState, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: true,
        ...(runItem.kind === 'start'
          ? {
            value: {
              kind: 'loop',
              markerKind: 'start',
              label: runItem.label ?? 'Loop',
              runs: Math.max(1, Math.floor(runItem.runs ?? 1)),
            } as const,
          }
          : {}),
      })
      continue
    }

    nextState = runExecutableNode(nextState, runItem, fallbackResId, {
      setup: true,
      conditionScale: changeScale,
      numericOperand: compiledBlock?.numericOperandByIndex[index],
      compiledBlock,
      nodeIndex: index,
    })
  }

  return nextState
}

type ExecutableRotationNode = Exclude<
  RotationNode,
  Extract<RotationNode, { type: 'loop' | 'note' }>
>

function runSetupUptimeNode(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'uptime' }>,
  fallbackResId: string,
  changeScale?: number,
  compiledRatio?: number,
): RotationExec {
  const scpResId = resNodeResId(state, node, fallbackResId)
  const participant = getPartRt(state, scpResId)
  const prmrRt = getPrmrRt(state)
  if (!participant || !prmrRt) {
    return ppndNspcEnt(state, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const ratio = Math.max(
    0,
    Math.min(
      1,
      evalRotVl(
        node.ratio,
        participant.runtime,
        { type: 'resonator', id: participant.seed.id },
        compiledRatio,
        prmrRt,
        participant.runtime,
        getActEnemy(state),
      ),
    ),
  )

  let nextState = state
  if (ratio > 0) {
    let branchState = cloneRotation(state)
    const nestedChangeScale = (changeScale ?? 1) * ratio
    branchState = runStpTms(branchState, node.setup, scpResId, nestedChangeScale)
    branchState = runStpTms(branchState, node.items, scpResId, nestedChangeScale)
    nextState = {
      ...state,
      overlay: branchState.overlay,
      numericTeam: branchState.numericTeam,
      offTune: branchState.offTune,
      tuneShifting: branchState.tuneShifting,
      offTuneSeal: branchState.offTuneSeal,
      rslvRtCch: branchState.rslvRtCch,
      mtrlGrphVrsn: branchState.mtrlGrphVrsn,
      mtrlGrph: branchState.mtrlGrph,
      dirtyGraphIds: branchState.dirtyGraphIds,
    }
  }

  return ppndNspcEnt(nextState, {
    nodeId: node.id,
    nodeType: node.type,
    executed: true,
    value: {
      kind: 'uptime',
      ratio,
    },
  })
}

// execute an uptime node by scaling numeric setup effects before its body, whose entries merge into the parent with
// the parent's weight unchanged
function runPtmNode(
  state: RotationExec,
  node: Extract<RotationNode, { type: 'uptime' }>,
  fallbackResId: string,
  compiledRatio?: number,
): RotationExec {
  const scpResId = resNodeResId(state, node, fallbackResId)
  const participant = getPartRt(state, scpResId)
  const rotRt = getPrmrRt(state)
  if (!participant || !rotRt) {
    return ppndNspcEnt(state, {
      nodeId: node.id,
      nodeType: node.type,
      executed: true,
    })
  }

  const ratio = Math.max(
    0,
    Math.min(
      1,
      evalRotVl(
        node.ratio,
        participant.runtime,
        { type: 'resonator', id: participant.seed.id },
        compiledRatio,
        rotRt,
        participant.runtime,
        getActEnemy(state),
      ),
    ),
  )

  const numericCheckpoint = checkpointNumericTeam(state.numericTeam)
  let branchState = cloneRotation(state, { shareNumericTeam: true })
  branchState = runStpTms(branchState, node.setup, scpResId, ratio)
  const setupRoutes = snapshotNumericRoutes(branchState.numericTeam)
  const setupState = branchState.mutableOverlay
    ? {
      ...branchState,
      overlay: cloneMutableOverlay(branchState.overlay),
      formulaRegisters: branchState.formulaRegisters.slice(),
    }
    : branchState
  branchState = {
    ...branchState,
    weight: state.weight,
    entries: [],
    scoreValues: branchState.scoreValues
      ? new Float64Array(branchState.scoreValues.length)
      : null,
    normalizedScoreValues: branchState.normalizedScoreValues
      ? new Float64Array(branchState.normalizedScoreValues.length)
      : null,
  }

  const result = runRotTimes(branchState, node.items, scpResId)

  appendAll(state.entries, result.entries)
  mergeNumericScore(state, result)
  if (state.nspcNtrs && result.nspcNtrs) {
    appendAll(state.nspcNtrs, result.nspcNtrs)
  }

  const routeChanges = diffNumericRoutes(setupRoutes, result.numericTeam)
  rollbackNumericTeam(numericCheckpoint)
  const nextState = mergePtmBodyOverlay(state, setupState, result, routeChanges)

  return ppndNspcEnt(nextState, {
    nodeId: node.id,
    nodeType: node.type,
    executed: true,
    value: {
      kind: 'uptime',
      ratio,
    },
  })
}

// execute a non-marker node after its enabled and when checks pass
function runExecutableNode(
  state: RotationExec,
  node: ExecutableRotationNode,
  fallbackResId: string,
  options: {
    setup?: boolean
    conditionScale?: number
    numericOperand?: number
    compiledBlock?: CompiledRotationBlock
    nodeIndex?: number
  } = {},
): RotationExec {
  if (node.type === 'feature') {
    return runFeatNode(state, node, fallbackResId)
  }
  if (node.type === 'condition') {
    return runCondNode(
      state,
      node,
      fallbackResId,
      options.conditionScale,
      options.compiledBlock,
      options.nodeIndex,
    )
  }
  if (node.type === 'repeat') {
    return runRptNode(state, node, fallbackResId, options.numericOperand)
  }
  return options.setup
    ? runSetupUptimeNode(state, node, fallbackResId, options.conditionScale, options.numericOperand)
    : runPtmNode(state, node, fallbackResId, options.numericOperand)
}

// find the loop-end node of a loop-start node in the same items list
function findLoopEndN(
  state: RotationExec,
  items: readonly RotationNode[],
  startNode: Extract<RotationNode, { type: 'loop'; kind: 'start' }>,
  startIndex?: number,
): number | null {
  const block = state.program?.blockByItems.get(items)
  const compiledIndex = startIndex ?? items.indexOf(startNode)
  if (block && compiledIndex >= 0) {
    const endIndex = block.loopEndByIndex[compiledIndex]
    return endIndex >= 0 ? endIndex : null
  }

  const foundIndex = items.findIndex((item) =>
    item.type === 'loop' &&
    item.kind === 'end' &&
    item.loopId === startNode.loopId,
  )

  return foundIndex >= 0 ? foundIndex : null
}

// the next index in a circular loop item list
function getNextLoopC(items: readonly RotationNode[], index: number): number {
  return items.length > 0 ? (index + 1) % items.length : 0
}

// whether a loop boundary has the given loop id
function isLoopBndrFo(
  node: RotationNode,
  loopId: string,
): boolean { return node.type === 'loop' && node.loopId === loopId }

// a loop reports its furthest executed position, including nested execution
// past the outer end marker; callers resume after that position
interface RotLoopRun {
  state: RotationExec
  // index of the last item this loop and its nested calls consumed
  resumeIndex: number
}

interface RotLoopFrm {
  items: readonly RotationNode[]
  startIndex: number
  loopId: string
  cursor: number
  run: number
  runs: number
  fallbackResId: string
  // loops completed in this frame's current pass, reset on every new run, because a nested loop runs again on each pass
  // of its parent
  finished: Set<string>
}

type RotLoopRunState = Pick<RotLoopFrm, 'loopId' | 'run' | 'runs'>

// create a loop execution frame from a loop-start node
function mkLoopFrm(
  items: readonly RotationNode[],
  startIndex: number,
  fallbackResId: string,
): RotLoopFrm | null {
  const startNode = items[startIndex]
  if (!startNode || startNode.type !== 'loop' || startNode.kind !== 'start') {
    return null
  }

  const runs = Math.max(1, Math.floor(startNode.runs ?? 1))
  return {
    items,
    startIndex,
    loopId: startNode.loopId,
    cursor: getNextLoopC(items, startIndex),
    run: 1,
    runs,
    fallbackResId: fallbackResId,
    finished: new Set(),
  }
}

// stamp the current loop-run bookkeeping into state
function setActLoopRu(state: RotationExec, frame: RotLoopRunState): RotationExec {
  const actLoopRunqi = {
    ...state.actLoopRunqi,
    [frame.loopId]: frame.runs,
  }
  return {
    ...state,
    actLoopRuns: {
      ...state.actLoopRuns,
      [frame.loopId]: frame.run,
    },
    actLoopRunqi,
    loopDivisor: mkLoopDivisor(actLoopRunqi),
  }
}

// finish the current top loop frame: advance to the loop's next run, or remove the loop when all runs are done
function fnshLoopFrm(
  state: RotationExec,
  stack: RotLoopFrm[],
): { state: RotationExec; stack: RotLoopFrm[] } {
  const frame = stack[stack.length - 1]
  if (!frame) {
    return { state, stack }
  }

  const parentStack = stack.slice(0, -1)
  if (frame.run < frame.runs) {
    const nextFrame = {
      ...frame,
      cursor: getNextLoopC(frame.items, frame.startIndex),
      run: frame.run + 1,
      finished: new Set<string>(),
    }
    return {
      state: setActLoopRu(state, nextFrame),
      stack: [...parentStack, nextFrame],
    }
  }

  const { [frame.loopId]: _removedRun, ...rmnnLoopRuns } = state.actLoopRuns
  const { [frame.loopId]: rmvd, ...rmnnLoopRunC } = state.actLoopRunqi
  void _removedRun
  void rmvd
  return {
    state: {
      ...state,
      actLoopRuns: rmnnLoopRuns,
      actLoopRunqi: rmnnLoopRunC,
      loopDivisor: mkLoopDivisor(rmnnLoopRunC),
    },
    stack: parentStack,
  }
}

// replace the current top loop frame with an updated one
function rplcTopLoopF(stack: RotLoopFrm[], frame: RotLoopFrm): RotLoopFrm[] {
  return [...stack.slice(0, -1), frame]
}

// advance the current top frame's cursor by one item
function dvncTopLoopF(stack: RotLoopFrm[]): RotLoopFrm[] {
  const frame = stack[stack.length - 1]
  if (!frame) {
    return stack
  }

  return rplcTopLoopF(stack, {
    ...frame,
    cursor: getNextLoopC(frame.items, frame.cursor),
  })
}

// whether a loop id is active in the nested stack, which prevents recursive entry of the same loop
function stckHasLoopI(stack: RotLoopFrm[], loopId: string): boolean {
  return stack.some((frame) => frame.loopId === loopId)
}

// execute one loop block with an explicit frame stack, which supports nested loops with separate run counts and
// cursors
function runLoopNodeFrameStack(
  state: RotationExec,
  items: readonly RotationNode[],
  startIndex: number,
  fallbackResId: string,
): RotLoopRun {
  const initialFrame = mkLoopFrm(items, startIndex, fallbackResId)
  if (!initialFrame) {
    return { state, resumeIndex: startIndex }
  }

  let nextState = setActLoopRu(state, initialFrame)
  let stack: RotLoopFrm[] = [initialFrame]
  // every frame created here is a nested loop in the same authored list, so one compiled block covers them; the
  // identity check handles a frame built over another list
  const compiledBlock = state.program?.blockByItems.get(items)
  const flagsAt = (frame: RotLoopFrm): number | undefined => (
    frame.items === items ? compiledBlock?.flagsByIndex[frame.cursor] : undefined
  )
  // nested frames share this items array, so the furthest index any of them consumed is the call's position; a nested
  // loop can cross this loop's end marker, and the caller resumes after that position
  let furthest = startIndex
  // skip a completed loop's start marker within the current enclosing pass; each new parent pass can invoke the
  // nested loop again
  const closeTopFrame = () => {
    const closing = stack[stack.length - 1]
    const finished = fnshLoopFrm(nextState, stack)
    nextState = finished.state
    if (closing && finished.stack.length < stack.length) {
      finished.stack[finished.stack.length - 1]?.finished.add(closing.loopId)
    }
    stack = finished.stack
  }

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (!frame || frame.items.length === 0 || frame.cursor === frame.startIndex) {
      closeTopFrame()
      continue
    }

    if (frame.items === items && frame.cursor > furthest) {
      furthest = frame.cursor
    }

    const item = frame.items[frame.cursor]
    if (!item) {
      closeTopFrame()
      continue
    }

    // encountering the matching loop boundary means this run finished
    if (isLoopBndrFo(item, frame.loopId)) {
      closeTopFrame()
      continue
    }

    const runItem = item
    if (runItem.type === 'note') {
      stack = dvncTopLoopF(stack)
      continue
    }
    if (runItem.type === 'loop') {
      // step over a loop that ran to completion, without entering or tracing it again, when the sequence wraps onto its
      // start
      if (runItem.kind === 'start' && frame.finished.has(runItem.loopId)) {
        stack = dvncTopLoopF(stack)
        continue
      }

      // explicit frames store cursor, run counter, and trace state, which makes nested authored loops independent of
      // javascript call-stack depth
      if (!shldRunRotNo(runItem, flagsAt(frame))) {
        nextState = ppndNspcEnt(nextState, {
          nodeId: runItem.id,
          nodeType: runItem.type,
          executed: false,
        })
        stack = dvncTopLoopF(stack)
        continue
      }

      nextState = ppndNspcEnt(nextState, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: true,
        ...(runItem.kind === 'start'
          ? {
            value: {
              kind: 'loop',
              markerKind: 'start',
              label: runItem.label ?? 'Loop',
              runs: Math.max(1, Math.floor(runItem.runs ?? 1)),
            } as const,
          }
          : {}),
      })

      if (runItem.kind === 'start') {
        // reject a loop id that is already active
        if (stckHasLoopI(stack, runItem.loopId)) {
          closeTopFrame()
          continue
        }

        const nstdStartNdx = frame.cursor
        // nested loops with lazy pass forks run those bodies and skip the shared marker template
        if (Object.keys(readPassForks(runItem)).length > 0) {
          const nested = runLoopNode(
            nextState,
            frame.items,
            nstdStartNdx,
            frame.fallbackResId,
          )
          nextState = nested.state
          frame.finished.add(runItem.loopId)
          if (nested.resumeIndex > frame.cursor) {
            stack = rplcTopLoopF(stack, {
              ...frame,
              cursor: nested.resumeIndex,
            })
          }
          stack = dvncTopLoopF(stack)
          continue
        }

        const nestedFrame = mkLoopFrm(frame.items, nstdStartNdx, frame.fallbackResId)
        // resume after the nested loop's end marker, so its body runs once in the parent frame; loops without a reachable end
        // resume after their start marker
        const nestedEnd = findLoopEndN(nextState, frame.items, runItem, frame.cursor)
        if (nestedEnd != null && nestedEnd > frame.cursor) {
          stack = rplcTopLoopF(stack, {
            ...frame,
            cursor: nestedEnd,
          })
        }
        stack = dvncTopLoopF(stack)
        if (nestedFrame) {
          nextState = setActLoopRu(nextState, nestedFrame)
          stack = [...stack, nestedFrame]
        }
        continue
      }

      stack = dvncTopLoopF(stack)
      continue
    }

    if (!shldRunRotNo(runItem, flagsAt(frame))) {
      nextState = ppndNspcEnt(nextState, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: false,
      })
      stack = dvncTopLoopF(stack)
      continue
    }

    nextState = runExecutableNode(nextState, runItem, frame.fallbackResId)

    stack = dvncTopLoopF(stack)
  }

  return { state: nextState, resumeIndex: furthest }
}

// loops with lazy pass forks run each resolved body as its own list; loops without forks use the marker frame-stack
// walker (free/nested markers)
function runLoopNode(
  state: RotationExec,
  items: readonly RotationNode[],
  startIndex: number,
  fallbackResId: string,
): RotLoopRun {
  const startNode = items[startIndex]
  if (!startNode || startNode.type !== 'loop' || startNode.kind !== 'start') {
    return { state, resumeIndex: startIndex }
  }

  const compiled = state.program?.blockByItems.get(items)?.loopsByIndex[startIndex]
  if (compiled) {
    const runs = compiled.passBlocks.length
    let nextState = state
    for (let run = 1; run <= runs; run += 1) {
      nextState = setActLoopRu(nextState, {
        loopId: startNode.loopId,
        run,
        runs,
      })
      nextState = runRotTimes(nextState, compiled.passBlocks[run - 1]!.items, fallbackResId)
    }

    const { [startNode.loopId]: _removedRun, ...rmnnLoopRuns } = nextState.actLoopRuns
    const { [startNode.loopId]: _removedCount, ...rmnnLoopRunC } = nextState.actLoopRunqi
    void _removedRun
    void _removedCount
    return {
      state: {
        ...nextState,
        actLoopRuns: rmnnLoopRuns,
        actLoopRunqi: rmnnLoopRunC,
        loopDivisor: mkLoopDivisor(rmnnLoopRunC),
      },
      resumeIndex: compiled.circular
        ? Math.max(startIndex, items.length - 1)
        : compiled.endIndex ?? startIndex,
    }
  }

  const passForks = readPassForks(startNode)
  if (Object.keys(passForks).length === 0) {
    return runLoopNodeFrameStack(state, items, startIndex, fallbackResId)
  }

  const runs = Math.max(1, Math.floor(startNode.runs ?? 1))
  const { body: template, endIndex, circular } = extractLoopExecutionBody(items, startIndex)
  let nextState = state

  for (let run = 1; run <= runs; run += 1) {
    const frame = {
      items,
      startIndex,
      loopId: startNode.loopId,
      cursor: startIndex,
      run,
      runs,
      fallbackResId,
    }
    nextState = setActLoopRu(nextState, frame)
    const body = resolveLoopPassBody(template, passForks, run)
    nextState = runRotTimes(nextState, body, fallbackResId)
  }

  const { [startNode.loopId]: _removedRun, ...rmnnLoopRuns } = nextState.actLoopRuns
  const { [startNode.loopId]: _rmvd, ...rmnnLoopRunC } = nextState.actLoopRunqi
  void _removedRun
  void _rmvd
  return {
    state: {
      ...nextState,
      actLoopRuns: rmnnLoopRuns,
      actLoopRunqi: rmnnLoopRunC,
      loopDivisor: mkLoopDivisor(rmnnLoopRunC),
    },
    // a circular loop consumes the remainder before wrapping to entries the caller passed; a forward loop resumes at its
    // end marker
    resumeIndex: circular ? Math.max(startIndex, items.length - 1) : endIndex ?? startIndex,
  }
}

// the main rotation interpreter: process nodes in order and update execution state after each
export function runRotTimes(
  state: RotationExec,
  items: readonly RotationNode[],
  fallbackResId: string = state.environment.prmrResId,
): RotationExec {
  let nextState = state
  const compiledBlock = state.program?.blockByItems.get(items)
  // each loop in this list is one call; with a wrap-around layout, a start marker after its end leaves the finished
  // loop finished
  const finishedLoops = new Set<string>()

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    const opcode = compiledBlock?.opcodes[index]
    if (!item || opcode === ROT_OP_NOTE) {
      continue
    }
    if (item.type === 'note') {
      continue
    }

    const runItem = item
    if (!shldRunRotNo(runItem, compiledBlock?.flagsByIndex[index])) {
      nextState = ppndNspcEnt(nextState, {
        nodeId: runItem.id,
        nodeType: runItem.type,
        executed: false,
      })
      continue
    }

    if (runItem.type !== 'loop') {
      if (opcode === ROT_OP_FEATURE) {
        const featureIndex = compiledBlock?.featureIndexByIndex[index] ?? -1
        nextState = runFeatNode(
          nextState,
          runItem as Extract<RotationNode, { type: 'feature' }>,
          fallbackResId,
          {
            compiledFeatureId: featureIndex >= 0
              ? state.program?.featureIds[featureIndex]
              : undefined,
          },
        )
      } else if (opcode === ROT_OP_CONDITION) {
        nextState = runCondNode(
          nextState,
          runItem as Extract<RotationNode, { type: 'condition' }>,
          fallbackResId,
          undefined,
          compiledBlock,
          index,
        )
      } else if (opcode === ROT_OP_REPEAT) {
        nextState = runRptNode(
          nextState,
          runItem as Extract<RotationNode, { type: 'repeat' }>,
          fallbackResId,
          compiledBlock?.numericOperandByIndex[index],
        )
      } else if (opcode === ROT_OP_UPTIME) {
        nextState = runPtmNode(
          nextState,
          runItem as Extract<RotationNode, { type: 'uptime' }>,
          fallbackResId,
          compiledBlock?.numericOperandByIndex[index],
        )
      } else {
        nextState = runExecutableNode(nextState, runItem, fallbackResId)
      }
      continue
    }

    // step over a loop that ran to completion
    if (runItem.kind === 'start' && finishedLoops.has(runItem.loopId)) {
      continue
    }

    nextState = ppndNspcEnt(nextState, {
      nodeId: runItem.id,
      nodeType: runItem.type,
      executed: true,
      ...(runItem.kind === 'start'
        ? {
          value: {
            kind: 'loop',
            markerKind: 'start',
            label: runItem.label ?? 'Loop',
            runs: Math.max(1, Math.floor(runItem.runs ?? 1)),
          } as const,
        }
        : {}),
    })

    // end markers are only meaningful inside runLoopNode
    if (runItem.kind === 'end') {
      continue
    }

    const endIndex = findLoopEndN(nextState, items, runItem, index)
    const loopRun = runLoopNode(nextState, items, index, fallbackResId)
    nextState = loopRun.state
    finishedLoops.add(runItem.loopId)

    // resume after the later of this loop's end marker and any nested loop's last item, because nested items after the
    // marker otherwise run again outside the loop context
    if (endIndex !== null && endIndex > index) {
      index = Math.max(endIndex, loopRun.resumeIndex)
      continue
    }

    // without a matching end marker, the loop runner consumes the rest of the list
    return nextState
  }

  return nextState
}

// evaluate the direct feature catalog of the active runtime, without walking rotation nodes
export function directFeatureRows(
  context: CombatContext,
  seed: ResSeed,
  options: {
    detail?: RunDetail
  } = {},
): DamageFeature[] {
  const actCat = makeRuntimeCat(context.runtime, seed)
  const damageOptions = dmgOptionsFor(options.detail ?? 'full')

  return actCat.features
    .filter((feature) => feature.variant !== 'subHit')
    .map((feature) => {
      const skill = actCat.skillsById[feature.skillId]
      if (!skill) {
        return null
      }

      const skillResult = prprRtSkll(context.runtime, skill, context)
      if (skillResult.visible === false) {
        return null
      }

      const ftrdSkll = slcSkllForFe(skillResult, feature)

      const result = calcNumericSkillDamage(
        context.numericTeam,
        context.numericLane,
        ftrdSkll,
        context.enemy,
        context.runtime.base.level,
        context.runtime.state.combat,
        damageOptions,
      )
      if (!shldNcldFeat(ftrdSkll, result)) {
        return null
      }

      const entry: DamageFeature = {
        id: feature.id,
        resonatorId: seed.id,
        resonatorName: seed.name,
        feature,
        skill: ftrdSkll,
        archetype: ftrdSkll.archetype,
        aggregationType: ftrdSkll.aggregationType,
        multiplier: 1,
        weight: 1,
        normal: result.normal,
        crit: result.crit,
        avg: result.avg,
        subHits: result.subHits,
        effectiveStats: resolveNumericEffectiveStats(
          context.numericTeam,
          context.numericLane,
          context.numericTeam.finals,
          ftrdSkll,
          context.enemy,
        ),
      }
      return entry
    })
    .filter((entry): entry is DamageFeature => entry !== null)
}

// run the full feature simulation: the active runtime's direct features, then the requested rotation program
export function runFeatureSimulation(
  context: CombatContext,
  seed: ResSeed,
  environment?: RunEnvironment,
  drctFeats?: DamageFeature[],
  options: SimulationOpts = {},
): {
  allFeatures: DamageFeature[]
  rotation: {
    sequence: { entries: DamageFeature[] }
    program: { entries: DamageFeature[] }
  }
} {
  const detail = options.detail ?? 'full'
  const allFeatures = drctFeats ?? directFeatureRows(context, seed, { detail })
  const prepNvrn = environment ?? prepareRunEnv(context, seed)
  const sequence = executeRotationProgram(
    prepNvrn,
    prepareRotationProgram(options.sequence ?? context.runtime.rotation.sequence),
    { detail },
  )
  const program = executeRotationProgram(
    prepNvrn,
    prepareRotationProgram(options.program ?? context.runtime.rotation.program),
    { detail },
  )

  return {
    allFeatures,
    rotation: {
      sequence: { entries: sequence.entries },
      program: { entries: program.entries },
    },
  }
}

// execute one explicit rotation and return its damage and inspection rows
export function runDetailedRotation(
  context: CombatContext,
  seed: ResSeed,
  environment?: RunEnvironment,
  options: DetailedRunOpts = {},
): ProgramResult {
  const prepNvrn = environment ?? prepareRunEnv(context, seed)
  return executeRotationProgram(
    prepNvrn,
    prepareRotationProgram(options.items ?? context.runtime.rotation.sequence),
    {
      inspect: true,
      detail: options.detail,
      includeSnapshots: options.includeSnapshots ?? false,
    },
  )
}
