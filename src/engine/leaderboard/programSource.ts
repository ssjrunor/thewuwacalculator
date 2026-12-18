/*
  Author: Runor Ewhro
  description: finds or generates a build's program. builds whose scored seat reads alike for the generator
               (domain/leaderboard/programKey.ts) share one, from an earlier build in the run, the store
               (rotationStore.ts), or a new generation, rebased onto each build's scenario.
*/

// a program that reads build stats is used for its build only
// a share of builds with a reused program also generate their own for comparison (programCheck), and a mismatch stops
//   sharing in that scenario
// a team without a plan runs the context's catalog rotation

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { ActionPlan } from '@/domain/rotationActions/types'
import { catalogRotationFallback, interpretTeamActions, interpretedProgram, rebaseInterpretation, type InterpretationResult,
  type InterpretedProgram } from '@/engine/rotationGen'
import { programIdentity } from './program'
import { scenarioReads } from './scoreReads'
import type { GroupScoringOptions, ScenarioScoringContext } from './types'

// a run's cached result per program key: the program, or the generator's refusal
type Remembered = { program: InterpretedProgram } | { refused: Extract<InterpretationResult, { status: 'unsupported' }> }

// the programs of a run of scores, by key, reused by builds after the first
export type ProgramMemo = Map<string, Remembered>

export type ProgramSource = 'generated' | 'stored' | 'shared'

export interface SourcedProgram {
  result: InterpretationResult
  source: ProgramSource
  // a reused program differed from the build's own in a check
  mismatch?: boolean
}

// a scenario's units without the scored seat's gear, for a stored program's key (rotationStore.ts keyOf adds the
// gear); one list per scenario and teammate set
const scenarioKeyReads = new WeakMap<ScenarioDef, { teammates: ScenarioScoringContext['teammates']; reads: string[] }>()
function keyReads(def: ScenarioDef, context: ScenarioScoringContext): string[] {
  const known = scenarioKeyReads.get(def)
  if (known?.teammates === context.teammates) return known.reads
  const reads = scenarioReads(def, context.teammates, context.deps, [])
  scenarioKeyReads.set(def, { teammates: context.teammates, reads })
  return reads
}

// the build's program in `def`: the team's plan run through the memo, the store or the generator, or the catalog
// rotation when the team has no plan
export async function programFor(def: ScenarioDef, plan: ActionPlan | undefined, scenario: CombatScenario,
  context: ScenarioScoringContext, memo: ProgramMemo, options: Pick<GroupScoringOptions, 'programCheck' | 'random'>): Promise<SourcedProgram> {
  if (!plan) {
    return { result: await catalogRotationFallback(context.interpreter, scenario, { code: 'missing-action-plan', teamId: def.teamId }),
      source: 'generated' }
  }
  const generate = context.generate ?? ((teamPlan, teamScenario) => interpretTeamActions(context.interpreter, teamPlan, teamScenario, { allowPartial: true }))
  const shelf = context.programs
  const reads = keyReads(def, context)
  const key = shelf ? await shelf.keyOf(plan, scenario, true, reads) : null
  let reused: { program: InterpretedProgram; source: 'stored' | 'shared' } | null = null
  if (key) {
    const known = memo.get(key)
    if (known && 'refused' in known) return { result: known.refused, source: 'shared' }
    if (known) reused = { program: known.program, source: 'shared' }
    else {
      const stored = await shelf!.get(key)
      if (stored) {
        memo.set(key, { program: stored })
        reused = { program: stored, source: 'stored' }
      }
    }
  }
  // a program that read build stats is used for its build only: generate it, or find it under the build's own key
  if (reused?.program.diagnostics.readsBuildStats) {
    const own = await shelf!.keyOf(plan, scenario, false, reads)
    const stored = own ? await shelf!.get(own) : null
    if (stored) return { result: rebaseInterpretation(stored, plan, scenario, { shared: true }), source: 'stored' }
    const result = await generate(plan, scenario)
    if (own && result.status === 'interpreted') await shelf!.put(own, interpretedProgram(result))
    return { result, source: 'generated' }
  }
  if (reused) {
    const result = rebaseInterpretation(reused.program, plan, scenario, { shared: true })
    if ((options.programCheck ?? 0) > 0 && (options.random ?? Math.random)() < options.programCheck!) {
      const own = await generate(plan, scenario)
      if (own.status !== 'interpreted' || programIdentity(own) !== programIdentity(result)) {
        // the key missed an input of this scenario's generator, so every later build generates its own, here and through the
        // store; earlier builds' scores are unchanged
        const unshared = { ...reused.program, diagnostics: { ...reused.program.diagnostics, readsBuildStats: true } }
        memo.set(key!, { program: unshared })
        await shelf!.put(key!, unshared)
        return { result: own, source: 'generated', mismatch: true }
      }
    }
    return { result, source: reused.source }
  }
  const result = await generate(plan, scenario)
  if (key && result.status === 'interpreted') {
    const program = interpretedProgram(result)
    memo.set(key, { program })
    // store under the shared key in both cases; a later build reads readsBuildStats there and generates its own
    await shelf!.put(key, program)
  } else if (key && result.status === 'unsupported') {
    memo.set(key, { refused: result })
  }
  return { result, source: 'generated' }
}
