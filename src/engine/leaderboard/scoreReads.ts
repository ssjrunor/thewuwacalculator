/*
  Author: Runor Ewhro
  description: lists the ruleset inputs that affect a scenario score.
*/

// resolve dependencies from the scenario and team builds, including the Echo IDs selected to fill empty slots

import { scenarioKey, type ScenarioDef } from '@/domain/leaderboard/ruleset'
import { resonatorForms } from '@/domain/rotationActions/identities'
import { teammateEchoes, teamSlotKey, type ResolvedTeammate } from './teammateBuilds'
import type { ScenarioInputDeps } from './scenarioInput'

// shared dependency key for units without a separate entity
export const SHARED_UNITS = 'shared'

// a unit covered by `shared`
export const isSharedUnit = (unit: string) => unit.startsWith('shared:') || unit.startsWith('enemy:')

// a unit of the echo catalog or the gear library: an echo, a set, or a shared unit
export const isCatalogUnit = (unit: string) => unit.startsWith('echo:') || unit.startsWith('set:') || isSharedUnit(unit)

// whether every unit in `reads` hashes alike in both rulesets
export function readsHold(reads: readonly string[], before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): boolean {
  for (const unit of reads) {
    if (unit === SHARED_UNITS) {
      for (const [name, hash] of after) if (isSharedUnit(name) && before.get(name) !== hash) return false
      for (const name of before.keys()) if (isSharedUnit(name) && !after.has(name)) return false
    } else if ((before.get(unit) ?? null) !== (after.get(unit) ?? null)) return false
  }
  return true
}

// use submitted gear for the scored member or the template when computing offline anchors
export function scenarioReads(def: ScenarioDef, teammates: ReadonlyMap<string, ResolvedTeammate>,
  deps: Pick<ScenarioInputDeps, 'echoes' | 'secondaryByCost'>, scored: Array<{ id: string; set?: number | null }> | null): string[] {
  const reads = new Set<string>([`def:${scenarioKey(def.id)}`, `plan:${def.teamId}`, `selection:${def.resonatorId}`,
    `selection-team:${def.teamId}`, `weapon:${def.weapon.id}`, SHARED_UNITS])
  const wear = (echoes: Array<{ id: string; set?: number | null }>) => {
    for (const echo of echoes) {
      reads.add(`echo:${echo.id}`)
      if (echo.set != null) reads.add(`set:${echo.set}`)
    }
  }
  for (const member of def.members) {
    for (const form of resonatorForms(member.resonatorId)) reads.add(`resonator:${form}`)
    // the seat's fixed build, the scored seat's too (its template without submitted gear): one unit per team slot
    reads.add(`teammates:${teamSlotKey(def.teamId, member.slot)}`)
    if (member.isContext && scored) { wear(scored); continue }
    const key = member.isContext ? teamSlotKey(def.teamId, member.slot) : member.teamSlot
    const template = key ? teammates.get(key) : undefined
    if (!template) continue
    reads.add(`weapon:${template.weapon.id}`)
    reads.add(`echo:${template.mainEchoId}`)
    for (const set of template.sets) reads.add(`set:${set.id}`)
    wear(teammateEchoes(template, key!, deps, []))
  }
  return [...reads].sort()
}
