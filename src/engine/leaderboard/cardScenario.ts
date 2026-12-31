/*
  Author: Runor Ewhro
  description: the submitted build alone: the card's resonator, sequence, echoes and weapon without teammates, shown
               as the card and stats while its scenarios are scored. the weapon has the leaderboard's assumed rank,
               because cards omit refinement.
*/

import type { BuildStats } from '@/domain/leaderboard/api'
import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import { ensureResonatorData } from '@/data/gameData'
import { getWpnById } from '@/data/catalog/weaponCatalogService'
import { makeEvaluationEnemy } from '@/engine/evaluation/evaluationAssumptions'
import { getTuneStrainMaxForMembers } from '@/engine/gameData/tuneStrain'
import { scenarioBuildStats } from './buildStats'
import { snapshotEchoes } from './scenarioInput'
import { leaderboardWeaponRank } from './weaponRank'
import { CARD_SCENARIO_ID } from './scenario'

// the submitted build as a one-seat scenario input. `fallback` is the weapon for a card that shows none (a
// scenario's); without one such a build has no card input
export function cardScenarioInput(snapshot: BuildSnapshot, fallback?: string | null): ScenarioInput {
  const resonatorId = snapshot.resonator.id
  const weaponId = snapshot.weapon.id ?? fallback
  if (!weaponId) throw new Error('the card drew no weapon and no scenario weapon stands in')
  const weapon = getWpnById(weaponId)
  return {
    v: 1,
    scenarioId: CARD_SCENARIO_ID,
    teamId: CARD_SCENARIO_ID,
    scoredSlot: 0,
    members: [{
      slot: 0,
      resonatorId,
      role: 'scored',
      mode: null,
      sequence: snapshot.resonator.sequence,
      weapon: { id: weaponId, rank: leaderboardWeaponRank(weaponId, weapon?.rarity ?? 5) },
      echoes: snapshotEchoes(snapshot),
    }],
    enemy: makeEvaluationEnemy(getTuneStrainMaxForMembers([resonatorId])),
  }
}

// the submitted build's own stats; null when the card cannot be rebuilt
export async function cardBuildStats(snapshot: BuildSnapshot, fallback?: string | null): Promise<BuildStats | null> {
  try {
    await ensureResonatorData([snapshot.resonator.id])
    return scenarioBuildStats(cardScenarioInput(snapshot, fallback))
  } catch {
    return null
  }
}
