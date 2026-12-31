/*
  Author: Runor Ewhro
  description: echo legality against the echo catalog and stat tables: the issues of one echo or a loadout, and the
               legal echo an editor draft commits.
*/

// the tables are the hydrated game data (echoStats.ts, echoCatalogService.ts), so a scoring session that points game
//   data at a ruleset's snapshot checks against that snapshot
// echoIssues reports and changes nothing; legalizeEcho repairs only substat values, by snapping each to its nearest
//   roll, and returns null for anything else off the tables

import { getEchoById } from '@/data/catalog/echoCatalogService'
import { ECHO_MAIN_STATS, ECHO_SIDE_STATS, getSbstStepP, snapToNrstSb } from '@/data/gameData/catalog/echoStats'
import type { EchoInstance } from '@/domain/entities/runtime'

// substat lines on one echo
export const MAX_SUBSTATS = 5

// total echo cost of one loadout
export const MAX_LOADOUT_COST = 12

// table values have at most one decimal, so equal values differ by float error only
const TOLERANCE = 1e-6

export type EchoIssue =
  // the id is not in the catalog; no other check runs
  | 'echo_unknown'
  // the set is not one of the echo's catalog sets
  | 'set'
  // the primary key is not offered at the echo's cost, or its value is not the table's
  | 'main_stat'
  // the secondary stat is not the cost's fixed stat
  | 'secondary_stat'
  // more than MAX_SUBSTATS substat lines
  | 'substat_count'
  // a substat key without a roll table, or a value that is not one of its rolls
  | 'substat_value'

export type LoadoutIssue =
  // the known echoes cost more than MAX_LOADOUT_COST
  | 'cost'
  // more than one echo is marked as the main echo
  | 'main_echo'

type EchoFields = Pick<EchoInstance, 'id' | 'set' | 'mainStats' | 'substats'>

const sameValue = (left: unknown, right: number) => typeof left === 'number' && Math.abs(left - right) < TOLERANCE

// a value that is one of the key's substat rolls
const isRoll = (key: string, value: unknown) => getSbstStepP(key).some((step) => sameValue(value, step))

// the ways one echo differs from the catalog and stat tables, empty for a legal echo
export function echoIssues(echo: EchoFields): EchoIssue[] {
  const definition = getEchoById(echo.id)
  if (!definition) return ['echo_unknown']
  const issues: EchoIssue[] = []
  if (!definition.sets.includes(echo.set)) issues.push('set')
  const primary = echo.mainStats?.primary
  const primaryValue = primary ? ECHO_MAIN_STATS[definition.cost]?.[primary.key] : undefined
  if (primaryValue == null || !sameValue(primary!.value, primaryValue)) issues.push('main_stat')
  const secondary = ECHO_SIDE_STATS[definition.cost]
  const shown = echo.mainStats?.secondary
  if (!secondary || shown?.key !== secondary.key || !sameValue(shown.value, secondary.value)) issues.push('secondary_stat')
  const lines = Object.entries(echo.substats ?? {})
  if (lines.length > MAX_SUBSTATS) issues.push('substat_count')
  if (lines.some(([key, value]) => !isRoll(key, value))) issues.push('substat_value')
  return issues
}

// the ways a loadout breaks the equip rules; each echo's own issues are echoIssues'. an echo missing from the catalog
// adds no cost
export function loadoutIssues(echoes: ReadonlyArray<Pick<EchoInstance, 'id' | 'mainEcho'> | null | undefined>): LoadoutIssue[] {
  const equipped = echoes.filter((echo) => echo != null)
  const cost = equipped.reduce((total, echo) => total + (getEchoById(echo.id)?.cost ?? 0), 0)
  const issues: LoadoutIssue[] = []
  if (cost > MAX_LOADOUT_COST) issues.push('cost')
  if (equipped.filter((echo) => echo.mainEcho).length > 1) issues.push('main_echo')
  return issues
}

// an echo editor's unsaved fields: the echo id, set, main echo flag, primary stat key and substat lines in order
export interface EchoDraftFields {
  id: string
  set: number
  mainEcho: boolean
  primaryKey: string
  substats: ReadonlyArray<readonly [string, number]>
}

// the legal echo for a draft, without a uid: main and secondary values from the cost's tables and every substat
// snapped to its nearest roll. null when the echo, set or primary key is off the tables, or a substat line is
// repeated, has no roll table, or is past MAX_SUBSTATS
export function legalizeEcho(draft: EchoDraftFields): Omit<EchoInstance, 'uid'> | null {
  const definition = getEchoById(draft.id)
  if (!definition || !definition.sets.includes(draft.set)) return null
  const primaryValue = ECHO_MAIN_STATS[definition.cost]?.[draft.primaryKey]
  const secondary = ECHO_SIDE_STATS[definition.cost]
  if (primaryValue == null || !secondary || draft.substats.length > MAX_SUBSTATS) return null
  const substats: Record<string, number> = {}
  for (const [key, value] of draft.substats) {
    if (key in substats || !getSbstStepP(key).length) return null
    substats[key] = snapToNrstSb(key, value)
  }
  return {
    id: definition.id,
    set: draft.set,
    mainEcho: draft.mainEcho,
    mainStats: {
      primary: { key: draft.primaryKey, value: primaryValue },
      secondary: { key: secondary.key, value: secondary.value },
    },
    substats,
  }
}
