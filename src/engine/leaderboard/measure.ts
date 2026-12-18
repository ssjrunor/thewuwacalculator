/*
  Author: Runor Ewhro
  description: measures a build's damage on its program, by replay or by the program compiled for a group's gear
               (evaluation/compiledMeasure.ts).
*/

// an evaluation context has one program prepared for the scored seat (evaluation/report.ts), shared by a group's
//   builds with one utility set plan
// the first build of a group on a context is replayed; with enough of the group left, the program is compiled, and
//   used when it measures that build the same as the replay
// a share of later builds (damageCheck) is also replayed, and a mismatch returns the context to the replay for the
//   rest of the group

import type { CombatScenario } from '@/domain/entities/combatScenario'
import { prepareProgramEvaluation, programEvaluationKey, replayMeasure, type ProgramEvaluation, type ProgramMeasure } from '@/engine/evaluation/report'
import { compileProgramMeasure, sameMeasure } from '@/engine/evaluation/compiledMeasure'
import { scoredContribution } from './contribution'
import { evaluationInputs, runProgram } from './run'
import { clock, type ExecutionGroup } from './types'

// evaluation contexts cached per executor; a group's builds rarely use more than one or two
const EVALUATION_CONTEXTS = 4

// the fewest builds left in a group for which compiling a context's program is faster: one compile costs about a few
// replays, and a compiled build a fraction of a millisecond (compiledMeasure.ts)
const COMPILE_MIN_BUILDS = 8

// maximum relative difference between a matching compiled DPR and run DPR. the run (detailed executor) and the
// scoring evaluation, which the compiled program models, differ by parts in 1e8, and a kit modelled differently by
// the compiler by parts in 1e4
const DPR_TOLERANCE = 1e-6

export const sameDpr = (compiled: number | undefined, run: number) => compiled != null && Number.isFinite(compiled)
  && Math.abs(compiled - run) <= DPR_TOLERANCE * Math.max(Math.abs(compiled), Math.abs(run))

// an evaluation context, and the measure of the last group scored on it
export interface EvaluationContext {
  evaluation: ProgramEvaluation | null
  // the group the measure below was selected for
  group?: ExecutionGroup
  // the compiled measure, once it matched the replay on the group's first build; else the replay
  compiled?: ProgramMeasure
  // whether the compiled measure's DPR matched a full run's here; until it does, and after a mismatch, every build runs
  // fully
  dpr?: 'checked' | 'failed'
}

type EvaluationArgs = Parameters<typeof prepareProgramEvaluation>

// a few evaluation contexts by their inputs (programEvaluationKey), most recently used last
export function evaluationContexts(): (input: EvaluationArgs[0], program: EvaluationArgs[1]) => EvaluationContext {
  const prepared = new Map<string, EvaluationContext>()
  return (input, program) => {
    const key = programEvaluationKey(input, program)
    const known = prepared.get(key)
    if (known) {
      prepared.delete(key)
      prepared.set(key, known)
      return known
    }
    const made: EvaluationContext = { evaluation: prepareProgramEvaluation(input, program) }
    prepared.set(key, made)
    for (const oldest of prepared.keys()) { if (prepared.size <= EVALUATION_CONTEXTS) break; prepared.delete(oldest) }
    return made
  }
}

// how one build was measured: the replay, or the compiled program (checked or not)
export interface Measured {
  measure: ProgramMeasure
  model: 'replay' | 'compiled'
  mismatch?: true
  compileMs?: number
  checkMs?: number
  // a sampled check build (group.damageCheck), run fully with its DPR checked too
  sampled?: true
}

// the measure for this build on its context
export function measureFor(context: EvaluationContext, evaluation: ProgramEvaluation, echoes: Parameters<ProgramMeasure>[0],
  group: ExecutionGroup | undefined): Measured {
  const replay = replayMeasure(evaluation)
  if (!group) return { measure: replay, model: 'replay' }
  if (context.group !== group) {
    context.group = group
    context.compiled = undefined
    if (group.left() < (group.compileMin ?? COMPILE_MIN_BUILDS)) return { measure: replay, model: 'replay' }
    const t0 = clock()
    const compiled = compileProgramMeasure(evaluation, group.worn, replay)
    const t1 = clock()
    if (!compiled) return { measure: replay, model: 'replay', compileMs: t1 - t0 }
    const agrees = sameMeasure(compiled(echoes), replay(echoes))
    if (agrees) { context.compiled = compiled; context.dpr = undefined }
    return { measure: replay, model: 'replay', compileMs: t1 - t0, checkMs: clock() - t1, ...(agrees ? {} : { mismatch: true }) }
  }
  if (!context.compiled) return { measure: replay, model: 'replay' }
  if (group.damageCheck > 0 && group.random() < group.damageCheck) {
    const t0 = clock()
    const agrees = sameMeasure(context.compiled(echoes), replay(echoes))
    const checkMs = clock() - t0
    if (!agrees) {
      context.compiled = undefined
      return { measure: replay, model: 'replay', mismatch: true, checkMs }
    }
    return { measure: context.compiled, model: 'compiled', checkMs, sampled: true }
  }
  return { measure: context.compiled, model: 'compiled' }
}

// a scenario's program measures for its scored seat: the seat's echoes, the replay, the full run's DPR, and the
// program compiled for given (echo id, set) pairs; for tests and tools, null without an evaluation context
export function programMeasures(scenario: CombatScenario) {
  const { projection, input, program } = evaluationInputs(scenario)
  const evaluation = prepareProgramEvaluation(input, program)
  if (!evaluation) return null
  const replay = replayMeasure(evaluation)
  return { echoes: projection.subjectRuntime.build.echoes, replay,
    // the full run's DPR for the scenario's own build (contribution.damage)
    runDpr: () => scoredContribution(runProgram(scenario)?.entries ?? [], projection.subjectRuntime.id).damage,
    compile: (worn: Iterable<readonly [string, number]>, fallback: ProgramMeasure = replay) => compileProgramMeasure(evaluation, worn, fallback) }
}
