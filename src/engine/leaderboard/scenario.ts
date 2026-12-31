/*
  Author: Runor Ewhro
  description: builds the app's CombatScenario from a ScenarioInput: one maxed member per seat with the input's
               sequence, weapon rank, echoes and resonance mode, the scored seat as the context member, and the
               scoring enemy as the target. the members' resonator data must be loaded
               (ensureResonatorData(scenarioResonatorIds(input))).
*/

import { cloneEchoLoadout } from '@/domain/entities/inventoryStorage'
import type { CombatScenario, ScenarioTeamMember } from '@/domain/entities/combatScenario'
import { combatScenarioId, makeScenarioTeam, teamMemberId } from '@/domain/entities/combatScenario'
import { type ScenarioInput, type ScenarioInputMember, scoredMember } from '@/domain/leaderboard/scenarioInput'
import { getMatrixEnhancement, MATRIX_PASSIVE, MATRIX_LIBERATION } from '@/data/gameData/matrix/registry'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { MAX_RES_LVL, MAX_WPN_LVL, makeCombatState, makeCustomBuff, makeResProfile, makeScenarioMemberFromProfile } from '@/engine/runtime/defaults'
import { makeCombatEnvironment, makeMemberManualEffect } from '@/engine/runtime/scenarioEnvironment'
import { wpnAtkAt } from '@/engine/runtime/weaponState'

export const CARD_SCENARIO_ID = 'card'

// control key for a resonator's resonance mode
export const modeControlKey = (resonatorId: string): string => `resonator:${resonatorId}:mode:value`

const scenarioMemberId = (slot: number) => teamMemberId(`lb:${slot}`)

export function scenarioResonatorIds(input: ScenarioInput): string[] {
  return input.members.map((member) => member.resonatorId)
}

// normalize progression while preserving the input sequence, weapon rank, Echo stats, and named resonance mode
function seatMember(member: ScenarioInputMember): ScenarioTeamMember {
  const seed = getResSeedBy(member.resonatorId)
  if (!seed) throw new Error(`Resonator ${member.resonatorId} is not loaded`)
  const base = makeScenarioMemberFromProfile(makeResProfile(seed, { maxed: true }))
  if (base.progression.level !== MAX_RES_LVL) throw new Error(`Resonator ${member.resonatorId} did not max`)
  return {
    ...base,
    id: scenarioMemberId(member.slot),
    progression: { ...base.progression, sequence: member.sequence },
    loadout: {
      weapon: {
        id: member.weapon.id,
        level: MAX_WPN_LVL,
        rank: member.weapon.rank,
        baseAtk: wpnAtkAt(member.weapon.id, MAX_WPN_LVL),
      },
      echoes: cloneEchoLoadout(member.echoes),
    },
    // other states start unset or at a scored rotation's stored peak, and the preamble writes each before the first hit;
    // the seat's mode is the authored one
    local: {
      ...base.local,
      controls: { ...member.controls, ...(member.mode ? { [modeControlKey(member.resonatorId)]: member.mode } : {}) },
    },
  }
}

// member ids preserve authored slot identity while the context member is placed first for the app runtime
export function createScenario(input: ScenarioInput): CombatScenario {
  const scored = scoredMember(input)
  if (!scored || scored.role !== 'scored') throw new Error(`${input.scenarioId}: no scored seat at ${input.scoredSlot}`)
  const authored = [...input.members].sort((a, b) => a.slot - b.slot).map(seatMember)
  for (const member of authored) {
    const profile = getMatrixEnhancement(member.resonatorId)
    if (!profile || input.scenarioId === CARD_SCENARIO_ID) continue
    member.local.controls[MATRIX_PASSIVE] = true
    if (profile.afterLiberation) member.local.controls[MATRIX_LIBERATION] ??= false
  }
  const context = authored.find(member => member.id === scenarioMemberId(input.scoredSlot))!
  const members = [context, ...authored.filter(member => member.id !== context.id)]

  return {
    id: combatScenarioId(input.scenarioId),
    revision: 0,
    team: makeScenarioTeam(members),
    contextMemberId: scenarioMemberId(input.scoredSlot),
    target: structuredClone(input.enemy),
    // default combat state, no target routing and no manual buffs
    environment: makeCombatEnvironment(
      makeCombatState(),
      { bySourceMemberId: Object.fromEntries(members.map((member) => [member.id, {}])) },
      members.map((member) => makeMemberManualEffect(member.id, makeCustomBuff())),
    ),
    program: { sequence: [], program: [], lastRanAt: null },
    // the plan chooses the opener independently of the app's context-first order
    initialOnFieldMemberId: authored[0].id,
  }
}
