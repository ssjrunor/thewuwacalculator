/*
  Author: Runor Ewhro
  description: the encounter and recipient settings of a scenario for building a rotation's combat graph.
*/

import type { CombatGraph } from '@/domain/entities/combatGraph'
import type { CombatScenario, EnvironmentTargetModifiers, TeamMemberId } from '@/domain/entities/combatScenario'
import { findCombatPart, makeCombatGraph } from '@/engine/runtime/combatGraph'

// encounter and recipient settings that can follow a program into candidate evaluation
export interface RotationCombatSetup {
  memberIdByResonatorId: Readonly<Record<string, TeamMemberId>>
  environmentTargetModifiers: EnvironmentTargetModifiers
  initialOnFieldResonatorId?: string
  targetsByRes?: Parameters<typeof makeCombatGraph>[0]['targetsByRes']
  environmentBuffsByMemberId?: CombatGraph['environmentBuffsByMemberId']
}

export function rotationCombatSetup(scenario: CombatScenario): RotationCombatSetup {
  return {
    memberIdByResonatorId: Object.fromEntries(scenario.team.members.map(member => [member.resonatorId, member.id])),
    environmentTargetModifiers: scenario.environment.targetModifiers,
    initialOnFieldResonatorId: scenario.team.members.find(member => member.id === scenario.initialOnFieldMemberId)?.resonatorId,
  }
}

export function prepareRotationGraph(
  input: Pick<Parameters<typeof makeCombatGraph>[0], 'actRt' | 'activeSeed' | 'partRts'>,
  targets: Record<string, string | null>,
  setup?: RotationCombatSetup,
): CombatGraph {
  const graph = makeCombatGraph({
    ...input,
    targetsByRes: setup?.targetsByRes ?? { [input.actRt.id]: targets },
    memberIdByResonatorId: setup?.memberIdByResonatorId,
    environmentBuffsByMemberId: setup?.environmentBuffsByMemberId,
    environmentTargetModifiers: setup?.environmentTargetModifiers,
  })
  if (setup?.initialOnFieldResonatorId) {
    const slot = findCombatPart(graph, setup.initialOnFieldResonatorId)
    if (slot) graph.activeSlotId = slot
  }
  return graph
}
