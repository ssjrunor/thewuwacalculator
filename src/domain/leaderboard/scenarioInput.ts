/*
  Author: Runor Ewhro
  description: one fully specified scenario, the rotation generator's whole input: the card's build in the scored seat
               with the scenario's weapon, and the fixed teammate builds in the others, all at level 90 with skills,
               traces and weapon maxed.
*/

import type { EnemyProfile } from '@/domain/entities/appState'
import type { EchoInstance } from '@/domain/entities/runtime'

export interface ScenarioInputMember {
  slot: number
  resonatorId: string
  role: 'scored' | 'teammate'
  mode: string | null
  sequence: number
  // level 90
  weapon: { id: string; rank: number }
  // five positional slots; null means unequipped, including the main slot
  echoes: Array<EchoInstance | null>
  // each condition at its highest value in the scored rotation, stored by scoring for the card's combat stats; runs are
  // unaffected, because the preamble writes every state before the first hit
  controls?: Record<string, string | number | boolean>
}

export interface ScenarioInputV1 {
  // supported-model omissions stored with the scored cell's input
  omissions?: Array<{ code: string; [key: string]: unknown }>
  v: 1
  scenarioId: string
  teamId: string
  scoredSlot: number
  // seat order, which is the rotation's slot order
  members: ScenarioInputMember[]
  // the scoring enemy: EVALUATION_ENEMY with the team's tune strain limit
  enemy: EnemyProfile
}

export type ScenarioInput = ScenarioInputV1

// the input's scored seat; undefined only on a malformed input
export const scoredMember = (input: Pick<ScenarioInput, 'members' | 'scoredSlot'>): ScenarioInputMember | undefined =>
  input.members.find((member) => member.slot === input.scoredSlot)

export type ScenarioInputIssue =
  | 'snapshot_version'
  | 'echo_count'
  | 'main_echo'
  | 'echo_slots'
  | 'sequence'
  | 'resonator_mismatch'
  | 'teammate_missing'
  | 'teammate_mismatch'
  | 'teammate_echo'

export type ScenarioInputResult =
  | { ok: true; input: ScenarioInput }
  | { ok: false; issues: ScenarioInputIssue[]; detail: string[] }
