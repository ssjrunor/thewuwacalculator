/*
  Author: Runor Ewhro
  description: the scoring contract: scoring a build in a scenario on a context (a ruleset's plans, teammates and
               catalog, a generator and an executor), measured against the ruleset's offline anchors
               (offlineExecutor.ts). a score ends as `unsupported` for a build or kit that cannot be scored, and as
               `error` for a failure.
*/

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { BuildStats, ScoredContribution } from '@/domain/leaderboard/api'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { ActionPlan } from '@/domain/rotationActions/types'
import type { InterpretationResult, InterpreterEnvironment } from '@/engine/rotationGen'
import type { ErRepair } from '@/engine/evaluation/erRepair'
import type { ScoreAnchors } from './scoreFormula'
import type { PeakControls } from './peakControls'
import type { ResolvedTeammate } from './teammateBuilds'
import type { ScenarioInputDeps } from './scenarioInput'
import type { ProgramShelf } from './rotationStore'
import type { ProgramDocument } from './program'

// milliseconds per scoring stage, for health and cost ordering, not stored with the score; in a worker isolate the
// clock advances only on i/o, so stages there read 0
export type ScoreTiming = Record<string, number>

export const clock = () => globalThis.performance?.now() ?? Date.now()

// how much of a score is computed: 'lean' skips the breakdown (the run's contribution, contribution.team and peaks)
// when the scored seat's DPR can be measured without it, and 'score' also skips the DPR, for a cell with a later fill
export type ScoreDetail = 'full' | 'lean' | 'score'

// the build's group (scoreScenarioGroup), with the state an executor shares across it; one object per group, which
// executors compare by identity
export interface ExecutionGroup {
  // every (echo id, set) pair worn in the scored seat by the group's builds
  worn: ReadonlyArray<readonly [string, number]>
  // the number of the group's builds left to execute, including this one
  left(): number
  // the share (0 to 1) of builds measured compiled that are also replayed and compared
  damageCheck: number
  // minimum remaining builds for compiling to pay off; the executor's default when absent
  compileMin?: number
  random: () => number
}

// the executor's input: the scenario with its generated program
export interface ExecutionRequest {
  // optional mechanics omitted when building or translating the scoring input
  omissions?: Array<{ code: string; [key: string]: unknown }>
  def: ScenarioDef
  input: ScenarioInput
  scenario: CombatScenario
  // absent when the build is scored alone
  group?: ExecutionGroup
  // full when absent
  detail?: ScoreDetail
}

export type ExecutionResult =
  | { status: 'ok'; damage: number; score: number; anchors: ScoreAnchors
      // the offline anchor state the score used (offlineAnchors.ts anchorStateKey)
      anchorKey: string
      contribution?: ScoredContribution
      omissions?: Array<{ code: string; [key: string]: unknown }>
      // the build's final energy regen, when the executor measured it
      energyRegen?: number
      // the in-fight energy regen of the submitted build, when the requirement check measured it
      fightEnergyRegen?: number
      // each member's conditions at their highest value in the run, stored on the input
      peaks?: PeakControls
      // the energy regen repair the score was measured with (evaluation/erRepair.ts); absent when none was needed
      erRepair?: ErRepair
      // the executor's stage timings
      timing?: ScoreTiming
      // how damage was measured (measure.ts measureFor): the program replayed, or compiled for the group
      damageModel?: 'replay' | 'compiled'
      // the compiled program's result differed from the replay's, so it and the rest of its group were replayed
      damageMismatch?: true
      // the scored seat's own damage per rotation, set on a lean result without a contribution
      dpr?: number
      // a lean result: no contribution or peaks, with `dpr` as the contribution's damage
      lean?: true
      // the compiled DPR differed from a full run's, so the context returned to full runs
      dprMismatch?: true }
  | { status: 'unsupported' | 'error'; reason: string; detail?: unknown; timing?: ScoreTiming }

// runs a generated program and scores its damage
export type RotationExecutor = (request: ExecutionRequest) => Promise<ExecutionResult>

// generates a team's program on a scenario; the rotation generator unless a caller substitutes one
export type RotationGenerator = (plan: ActionPlan, scenario: CombatScenario) => Promise<InterpretationResult>

export interface ScenarioScore {
  scenarioId: string
  status: 'ok' | 'unsupported' | 'error'
  damage: number | null
  contribution: ScoredContribution | null
  // null unless ok
  score: number | null
  program: ProgramDocument | null
  programText: string | null
  programSha256: string | null
  // how programSha256 was hashed (PROGRAM_HASH_V), from the code that hashed it; absent on a row without one
  programV?: number
  // the scored seat's build stats; null when the scenario input could not be built
  stats: BuildStats | null
  input: ScenarioInput | null
  anchors: ScoreAnchors | null
  // the offline anchor state behind `anchors`
  anchorKey: string | null
  // the scored build's final energy regen, when the executor measured it (after any energy regen repair)
  energyRegen: number | null
  // the in-fight energy regen of the submitted build, when the requirement check measured it
  fightEnergyRegen?: number
  // the energy regen repair behind the score; null when the build met its case's requirement. a short repair scores 0,
  // because the build cannot sustain the rotation, and `contribution` is the submitted build's
  erRepair: ErRepair | null
  // the scored seat's own damage per rotation (the board's DPR): contribution.damage, or the compiled value on a lean
  // score; null without either
  dpr: number | null
  // scored lean: no contribution or peaks until the breakdown is requested
  lean?: true
  // the source of `anchors`, always the ruleset's offline anchors, stored for a rollout's comparison
  anchorSource: 'offline' | null
  // the ruleset units read by the score (scoreReads.ts); null when the scenario input could not be built
  reads: string[] | null
  // a short code for a row that is not ok, or 'partial_data' for an ok score with omissions
  reason: string | null
  detail: unknown
  // time per stage; absent on rows that stopped before any stage ran
  timing?: ScoreTiming
  // the program's origin: generated for this build, read from the store, or shared by an earlier build of the group;
  // absent when no program was reached
  programSource?: 'generated' | 'stored' | 'shared'
  // set when a check found a reused program different from the build's own; the score used the build's own
  programMismatch?: boolean
  // how the executor measured damage
  damageModel?: 'replay' | 'compiled'
  // the compiled program differed from the replay on this build, whose score is the replay's
  damageMismatch?: boolean
  // the compiled DPR differed from a full run's on this build's context
  dprMismatch?: boolean
}

export interface ScenarioScoringContext {
  interpreter: InterpreterEnvironment
  // defaults to interpretTeamActions on `interpreter`
  generate?: RotationGenerator
  // a team's action plan, parsed into a fresh copy on each call (OpenedRuleset.plan)
  plan(teamId: string): Promise<ActionPlan | undefined>
  teammates: ReadonlyMap<string, ResolvedTeammate>
  deps: ScenarioInputDeps
  execute: RotationExecutor
  // the lookup and storage of programs (rotationStore.ts programShelf); without it every build generates
  programs?: ProgramShelf
}

// how a group shares and checks programs and measures
export interface GroupScoringOptions {
  // share (0 to 1) of builds with a reused program that also generate their own for comparison; default 0
  programCheck?: number
  // the random draw behind both checks; Math.random by default
  random?: () => number
  // called for each build's score as it finishes, in order
  onScore?: (score: ScenarioScore, index: number) => void
  // share (0 to 1) of builds measured by a compiled program that are also replayed for comparison; default 0. the first
  // build of a group on each evaluation context is always compared (measure.ts measureFor)
  damageCheck?: number
  // minimum remaining builds in the group for an executor to compile a program; the executor's default when unset
  compileMin?: number
  // detail of each build's score: one for the group or one per snapshot; full when unset
  detail?: ScoreDetail | ReadonlyArray<ScoreDetail>
}
