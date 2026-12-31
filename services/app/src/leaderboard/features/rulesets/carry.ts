/*
  Author: Runor Ewhro
  description: selects the boards a rollout carries over, on which every build scores the same under both rulesets.
*/

// a board is carried when both rulesets have the same scenarios in the same cells, with equal data fingerprints
//   (tools/lib/fingerprint.mjs), equal offline anchors, the same scorer or a check that found every sample alike
//   (checks.ts), and equal hashes of every unit a build can read: the scenario's own, and every echo, set, enemy and
//   shared unit
// a carried board installs nothing during the rollout, and go-live renames its tables (BoardStore.carryLive)
// a missing manifest, unit file or fingerprint carries nothing

import { resonatorForms } from '@lb/scoring'
import type { RulesetManifest } from '@lb/contract/ruleset'
import type { ScenarioRow } from '../../db/rulesets.ts'
import { rulesetScenarios, scenarioKey } from '../../db/rulesets.ts'
import type { ApiEnv } from '../../../env.ts'
import { rulesetKey, rulesetObject } from '../../shared/r2.ts'

export interface CarrySide {
  manifest: RulesetManifest
  // units.json's unit hashes, or null for a ruleset without units
  units: Record<string, string> | null
  // units.json's generator code hash (the packaging checkout's), or null
  generator: string | null
  scenarios: ScenarioRow[]
}

// units any build of any board can read: the echoes and sets, and the shared and enemy data
const GLOBAL_UNIT = /^(echo|set|enemy|shared):/

// the catalog fields that fix a cell on its board; the board's entries and facets are unchanged only when they match
const cellShape = (row: ScenarioRow) => JSON.stringify([row.cell, row.team_id, row.recipe_sha256, row.team_key, row.team_rank,
  row.weapon_id, row.weapon_rank, row.weapon_role, row.members])

const anchorHashes = (manifest: RulesetManifest, resonator: string): Map<string, string> => {
  const dir = manifest.files.anchors
  const out = new Map<string, string>()
  if (!dir) return out
  const prefix = `${dir}${resonator}/`
  for (const [path, entry] of Object.entries(manifest.hashes)) if (path.startsWith(prefix)) out.set(path, entry.sha256)
  return out
}

const sameMap = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value)

// the units a scenario reads for every build (scoreReads.ts scenarioReads, without the build's own gear); the
// scenario's fingerprint covers the teammates' gear
function scenarioUnits(row: ScenarioRow): string[] {
  const units = [`def:${scenarioKey(row)}`, `plan:${row.team_id}`, `selection:${row.resonator_id}`, `selection-team:${row.team_id}`,
    `weapon:${row.weapon_id}`]
  // members are in seat order (db/rulesets.ts), and each seat's fixed build is its team slot's unit
  for (const [seat, member] of (JSON.parse(row.members) as string[]).entries()) {
    for (const form of resonatorForms(member)) units.push(`resonator:${form}`)
    units.push(`teammates:${row.team_id}:${seat}`)
  }
  return units
}

// the resonators whose boards are unchanged between `from` and `to`; `codeHolds` returns whether the new scorer
// scores a scenario (by key) the same
export function carriedResonators(from: CarrySide, to: CarrySide, codeHolds: (key: string) => boolean): string[] {
  if (!from.units || !to.units) return []
  // a board with unsampled cells scored by live search is not carried, and its scores are offered individually
  if (from.manifest.anchorPolicy !== 'offline-only') return []
  const fromUnits = new Map(Object.entries(from.units))
  const toUnits = new Map(Object.entries(to.units))
  // a change to a unit that any build may read affects every board
  const global = (units: Map<string, string>) => new Map([...units].filter(([key]) => GLOBAL_UNIT.test(key)))
  if (!sameMap(global(fromUnits), global(toUnits))) return []

  const byResonator = (rows: ScenarioRow[]) => {
    const out = new Map<string, Map<string, ScenarioRow>>()
    for (const row of rows) {
      const board = out.get(row.resonator_id) ?? new Map<string, ScenarioRow>()
      board.set(scenarioKey(row), row)
      out.set(row.resonator_id, board)
    }
    return out
  }
  const before = byResonator(from.scenarios)
  const after = byResonator(to.scenarios)
  const carried: string[] = []
  for (const [resonator, next] of after) {
    const old = before.get(resonator)
    if (!old || old.size !== next.size) continue
    const unchanged = [...next].every(([key, row]) => {
      const was = old.get(key)
      if (!was || cellShape(was) !== cellShape(row)) return false
      if (!row.data_fingerprint || row.data_fingerprint !== was.data_fingerprint || !codeHolds(key)) return false
      return scenarioUnits(row).every((unit) => (fromUnits.get(unit) ?? null) === (toUnits.get(unit) ?? null))
    })
    if (unchanged && sameMap(anchorHashes(from.manifest, resonator), anchorHashes(to.manifest, resonator))) carried.push(resonator)
  }
  return carried.sort()
}

// a ruleset's side of the comparison from its published files, or null when one is missing
export async function carrySide(env: Pick<ApiEnv, 'DB' | 'LB_DATA'>, rulesetId: string): Promise<CarrySide | null> {
  const manifest = await (await env.LB_DATA.get(rulesetKey(rulesetId, 'manifest.json')))?.json<RulesetManifest>()
  if (!manifest) return null
  const path = manifest.files.units
  const file = path ? await (await rulesetObject(env.LB_DATA, rulesetId, path, manifest))?.json<{ units: Record<string, string>; generator?: string }>() : null
  return { manifest, units: file?.units ?? null, generator: file?.generator ?? null, scenarios: await rulesetScenarios(env.DB, rulesetId) }
}
