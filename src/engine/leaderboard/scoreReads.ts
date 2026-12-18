/*
  Author: Runor Ewhro
  description: the ruleset units read by a scenario score (named in services/leaderboard/tools/lib/units.mjs), which a
               rollout compares by name and hash before reusing a stored score.
*/

// a score reads its def, plan and selections, each member's resonator data and authored build, the scenario weapon,
//   the scored seat's echoes and sets, and `shared`
// names are resolved from the build, so a catalog change that selects another filler echo changes them

import { scenarioKey, type ScenarioDef } from '@/domain/leaderboard/ruleset'
import { resonatorForms } from '@/domain/rotationActions/identities'
import { teammateEchoes, teamSlotKey, type ResolvedTeammate } from './teammateBuilds'
import type { ScenarioInputDeps } from './scenarioInput'

// the single name for every unit without an entity of its own (shared:<path>, enemy:<id>)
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

// units read by a scenario's score; `scored` is the scored seat's gear: the submitted build's echoes for a score, or
// the authored template's for the offline anchors (null resolves the template)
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
    for (const form of resonatorForms(member.resonatorId)) { reads.add(`resonator:${form}`); reads.add(`teammates:${form}`) }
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
