/*
  Author: Runor Ewhro
  description: a rotation's conditions at their highest values during the run (toggles on, the largest number or stack
               count, the highest option index), stored on the scored input so a card's combat stats include every
               effect its rotation enables. runs are unaffected, because the preamble writes every state before the
               first hit.
*/

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { ResRuntime } from '@/domain/entities/runtime'
import type { RuntimeValue, SourceState } from '@/domain/gameData/contracts'
import type { InspectEntry } from '@/engine/rotation/runTypes'
import { rotationMemberStates } from '@/engine/rotation/openingChoices'
import { projectScenarioEngineRuntimes } from '@/engine/runtime/scenarioRuntime'

// each member's peak control values, by resonator id
export type PeakControls = Record<string, Record<string, RuntimeValue>>

// the higher of two values of one control; a string outside the known select options leaves the earlier value
function higher(state: SourceState | undefined, held: RuntimeValue, next: RuntimeValue): RuntimeValue {
  if (state?.kind === 'select') {
    const at = (value: RuntimeValue) => (state.options ?? []).findIndex((option) => String(option.id) === String(value))
    return at(next) > at(held) ? next : held
  }
  if (typeof held === 'boolean' || typeof next === 'boolean') return Boolean(held) || Boolean(next)
  if (typeof held === 'number' && typeof next === 'number') return Math.max(held, next)
  return held
}

// the highest value of every member control at a hit of the run, read from the run's inspection snapshots
export function peaksOfRun(scenario: CombatScenario, inspection: readonly InspectEntry[]): PeakControls {
  const { subjectRuntime } = projectScenarioEngineRuntimes(scenario)
  // look up a member's states once, because they depend on its equipment, which is fixed during a run
  const statesById = new Map<string, Map<string, SourceState>>()
  const statesOf = (runtime: ResRuntime) => {
    let states = statesById.get(runtime.id)
    if (!states) {
      states = new Map(rotationMemberStates(runtime, subjectRuntime).map((state) => [state.controlKey, state]))
      statesById.set(runtime.id, states)
    }
    return states
  }
  const peaks: PeakControls = {}
  for (const entry of inspection) {
    for (const runtime of Object.values(entry.runtimeById ?? {})) {
      const states = statesOf(runtime)
      const peak = (peaks[runtime.id] ??= {})
      for (const [key, value] of Object.entries(runtime.state.controls)) {
        peak[key] = key in peak ? higher(states.get(key), peak[key], value) : value
      }
    }
  }
  return peaks
}

// the input with each member's peaks, for createScenario; members without recorded peaks are unchanged
export function withInputPeaks(input: ScenarioInput, peaks: PeakControls): ScenarioInput {
  return { ...input, members: input.members.map((member) => {
    const peak = peaks[member.resonatorId]
    return peak ? { ...member, controls: { ...peak } } : member
  }) }
}
