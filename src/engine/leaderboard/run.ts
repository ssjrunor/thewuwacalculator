/*
  Author: Runor Ewhro
  description: the engine calls for scoring a scenario: its full program run with inspection snapshots (contribution,
               team ledger, peaks), the damage evaluation's inputs, and the scored seat's in-fight energy regen
               (evaluation/erRepair.ts).
*/

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { SkillDef } from '@/domain/entities/stats'
import { executeCombatScenarioProgram, prepareCombatScenario, scenarioSimulationSetup } from '@/engine/pipeline/combatScenario'
import { executeRotationScore, prepareRotationProgram } from '@/engine/rotation/execute'
import { materializeFinalPlane } from '@/engine/rotation/numericLayout'
import { projectScenarioEngineRuntimes } from '@/engine/runtime/scenarioRuntime'
import type { prepareProgramEvaluation } from '@/engine/evaluation/report'

// the scenario's program run in full; null when it cannot run
export const runProgram = (scenario: CombatScenario) => executeCombatScenarioProgram(prepareCombatScenario(scenario))

type EvaluationArgs = Parameters<typeof prepareProgramEvaluation>

// the scenario as input for damage evaluation: the scored seat's runtime among the team's, and the program
export function evaluationInputs(scenario: CombatScenario) {
  const projection = projectScenarioEngineRuntimes(scenario)
  const input: EvaluationArgs[0] = { scenarioId: scenario.id, memberId: scenario.contextMemberId, runtime: projection.subjectRuntime,
    enemy: scenario.target, runtimesById: projection.runtimesById }
  const program: EvaluationArgs[1] = { items: scenario.program.program, combatSetup: scenarioSimulationSetup(scenario, projection) }
  return { projection, input, program }
}

// the resonance energy from one landing of a skill: its damage entries' energy, each counted at most as often as the
// skill lands (a sub-hit feature has its entry's full count and lands once)
function skillEnergy(skill: SkillDef): number {
  const lands = skill.hits.reduce((total, hit) => total + hit.count, 0)
  let energy = 0
  for (const entry of skill.damageEntries ?? []) {
    energy += (entry.energy ?? entry.energyValues?.[0] ?? 0) * Math.min(entry.count, lands)
  }
  return energy
}

// the scored seat's in-fight energy regen: its final energy regen on each of its own hits, runtime buffs included
// (from a main echo, its kit or a teammate), averaged by the energy from each hit. null when its hits give no energy
export function fightEnergyRegen(scenario: CombatScenario): number | null {
  const prepared = prepareCombatScenario(scenario)
  const environment = prepared.workspace.rotNvrn
  if (!environment) return null
  const seat = projectScenarioEngineRuntimes(scenario).subjectRuntime.id
  let energy = 0
  let weighted = 0
  executeRotationScore(environment, prepareRotationProgram(scenario.program.program), {
    aggregationType: 'damage',
    onDamageInvocation: (invocation) => {
      if (invocation.resonatorId !== seat) return
      const share = skillEnergy(invocation.skill) * invocation.weight * invocation.nodeMultiplier / (invocation.loopDivisor || 1)
      if (!(share > 0)) return
      energy += share
      weighted += share * materializeFinalPlane(invocation.finalPlane, invocation.finalOffset).energyRegen
    },
  })
  return energy > 0 ? weighted / energy : null
}
