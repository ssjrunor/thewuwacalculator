/*
  Author: Runor Ewhro
  description: builds scenario definitions for each scored resonator, team, weapon, and seat mode.
*/

import type { ScenarioDef, ScenarioMember, WeaponRole } from '@/domain/leaderboard/ruleset'
import { canonicalResonatorId } from '@/domain/rotationActions/identities'
import { teamSlotKey } from './teammateBuilds'
import { assertScenarioSelectionLimits } from '@/domain/leaderboard/scenarioLimits'

// scripts/leaderboard/data/scenarios.json
export interface ScenariosFile {
  schema: 1
  // team id -> its seats in rotation order
  teams: Record<string, Array<{ resonatorId: string; mode: string | null }>>
  // scored resonator -> its teams (best first) and the weapons it is scored with
  resonators: Record<string, {
    teams: string[]
    contextSequence?: number
    // the limit `cap` on this resonator's teammates' crit rate in the fight, before the scored seat's own crit rate buff,
    // because crit rate past 100% has no effect. `excess` is how far each team slot's fixed build exceeds it
    // (scripts/leaderboard/tools/teammate-crit.mjs), converted to twice as much crit damage in this resonator's
    // scenarios
    teammateCrit?: { cap: number; excess: Record<string, number> }
    weapons: Array<{ id: string; rank: number; role: WeaponRole }>
  }>
}

export interface ScenarioDefsInput {
  rulesetId: string
  scenarios: ScenariosFile
  // sha-256 of each team's rotation recipe
  recipeHashes: Record<string, string>
}

export function scenarioDefs({ rulesetId, scenarios, recipeHashes }: ScenarioDefsInput): ScenarioDef[] {
  assertScenarioSelectionLimits(scenarios.resonators)
  const defs: ScenarioDef[] = []
  for (const [resonatorId, entry] of Object.entries(scenarios.resonators)) {
    const scored = canonicalResonatorId(resonatorId)
    entry.teams.forEach((teamId, teamIndex) => {
      const seats = scenarios.teams[teamId]
      if (!seats) throw new Error(`Unknown team ${teamId} for ${resonatorId}`)
      const hash = recipeHashes[teamId]
      if (!hash) throw new Error(`No recipe hash for team ${teamId}`)
      const members: ScenarioMember[] = seats.map((seat, slot) => {
        const isContext = canonicalResonatorId(seat.resonatorId) === scored
        const critExcess = isContext ? undefined : entry.teammateCrit?.excess[teamSlotKey(teamId, slot)]
        return {
          slot: slot as 0 | 1 | 2,
          resonatorId: seat.resonatorId,
          mode: seat.mode,
          teamSlot: isContext ? null : teamSlotKey(teamId, slot),
          isContext,
          ...(critExcess ? { critExcess } : {}),
        }
      })
      if (members.filter((member) => member.isContext).length !== 1) {
        throw new Error(`Team ${teamId} does not seat ${resonatorId} exactly once`)
      }
      const teamKey = seats.map((seat) => canonicalResonatorId(seat.resonatorId)).sort().join('-')
      for (const weapon of entry.weapons) {
        defs.push({
          id: `${rulesetId}:${scored}:${teamId}:${weapon.id}`,
          resonatorId: scored,
          teamId,
          recipeSha256: hash,
          teamKey,
          teamRank: teamIndex + 1,
          ...(entry.contextSequence == null ? {} : { contextSequence: entry.contextSequence }),
          members,
          weapon: { id: weapon.id, rank: weapon.rank, role: weapon.role },
        })
      }
    })
  }
  return defs
}
