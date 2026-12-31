/*
  Author: Runor Ewhro
  description: splits a ruleset package into content-hashed units, the data a result can read.
*/

// one unit per entity, from every file with a part of it (a resonator's includes its Endstate Matrix entry):
//   resonator:<id>, weapon:<id>, echo:<id>, set:<id>, plan:<team>, teammates:<team>:<seat>, selection:<resonator>, selection-team:<team>, def:<resonator:team:weapon>;
//   the rest is shared:<path>, read by every result
// the ruleset's own id is removed from every text, so equal units of two rulesets hash the same
// read by anchor generation (each case's units), packages (units.json), rollouts (a score's units) and data
//   fingerprints (fingerprint.mjs)

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { actionPlanForHash } from '../../../../src/domain/rotationActions/timelines.ts'

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24)

// whether JSON.stringify writes a value in canonical form: every object's keys in ascending order as listed (index
// keys are listed first), no undefined array entries and no toJSON. most package values pass
function sortedAsListed(value) {
  if (value === null || typeof value !== 'object') return true
  if (typeof value.toJSON === 'function') return false
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') return false
      if (item !== null && typeof item === 'object' && !sortedAsListed(item)) return false
    }
    return true
  }
  const keys = Object.keys(value)
  for (let index = 1; index < keys.length; index += 1) if (!(keys[index - 1] < keys[index])) return false
  for (const key of keys) {
    const item = value[key]
    if (typeof item === 'function' || typeof item === 'symbol' || !sortedAsListed(item)) return false
  }
  return true
}

// canonical json: sorted keys
export function canonical(value) {
  if (value !== null && typeof value === 'object' && sortedAsListed(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

// folders of one file per entity, named by its id
const ENTITY_DIRS = [
  ['data/resonators/runtime-bundles/', 'resonator'], ['data/resonators/worker-bundles/', 'resonator'],
  ['interpreter/characters/', 'resonator'], ['data/weapons/runtime-bundles/', 'weapon'],
]

const bySource = (entry) => entry?.source ? [entry.source.type === 'echoSet' ? 'set' : entry.source.type, entry.source.id] : null
const bySelf = (entry) => entry?.type ? [entry.type === 'echoSet' ? 'set' : entry.type, entry.id] : null

// files with entries of several entities: split(value, take) passes each entry to take(entry, kind, id), which stores
// it for a known entity, and returns the rest of the file for the shared unit
const SPLIT = {
  'data/resonators/catalog.json': (list, take) => list.filter((e) => !take(e, 'resonator', e.id)),
  'data/resonators/picker-catalog.json': (list, take) => list.filter((e) => !take(e, 'resonator', e.id)),
  'data/resonators/damage-entries.json': (list, take) => list.filter((e) => !take(e, 'resonator', e.resonatorId)),
  'data/resonators/details.json': (byId, take) => Object.fromEntries(Object.entries(byId).filter(([id, e]) => !take(e, 'resonator', id))),
  'data/resonators/sources.json': (list, take) => list.filter((e) => !take(e, ...bySource(e) ?? [])),
  'data/resonators/feature-ids.json': (list, take, ctx) => list.filter((id) => !take(id, 'resonator', ctx.featureOwner(id))),
  'data/source-manifest.json': ({ featureIds, sources, ...rest }, take, ctx) => ({ ...rest,
    featureIds: featureIds.filter((id) => !take(id, 'resonator', ctx.featureOwner(id))),
    sources: sources.filter((e) => !take(e, ...bySelf(e) ?? [])) }),
  'data/weapons/catalog.json': (list, take) => list.filter((e) => !take(e, 'weapon', e.id)),
  'data/weapons/core-catalog.json': ({ weapons, ...rest }, take) => ({ ...rest, weapons: weapons.filter((e) => !take(e, 'weapon', e.id)) }),
  'data/weapons/sources.json': (list, take) => list.filter((e) => !take(e, ...bySource(e) ?? [])),
  'data/echoes/catalog.json': (list, take) => list.filter((e) => !take(e, 'echo', e.id)),
  'data/echoes/sources.json': (list, take) => list.filter((e) => !take(e, ...bySource(e) ?? [])),
  'data/sonata/sets.json': (list, take) => list.filter((e) => !take(e, 'set', e.id)),
  'data/sonata/effects.json': (list, take) => list.filter((e) => !take(e, 'set', e.id)),
  // each Endstate Matrix enhancement is part of its resonator: a change moves only the boards with that resonator in a seat
  'data/matrix/catalog.json': ({ permanent, ...rest }, take) => ({ ...rest,
    permanent: (permanent ?? []).flatMap(({ resonatorIds, ...enhancement }) => {
      const left = resonatorIds.filter((id) => !take(enhancement, 'resonator', id))
      return left.length ? [{ ...enhancement, resonatorIds: left }] : []
    }) }),
  'interpreter/characters/index.json': ({ rulesets, ...rest }, take) => ({ ...rest,
    rulesets: Object.fromEntries(Object.entries(rulesets ?? {}).filter(([id, e]) => !take(e, 'resonator', id))) }),
  'interpreter/gear/triggers.json': ({ weapons, echoes, sonatas, ...rest }, take) => ({ ...rest,
    weapons: Object.fromEntries(Object.entries(weapons ?? {}).filter(([id, e]) => !take(e, 'weapon', id))),
    echoes: Object.fromEntries(Object.entries(echoes ?? {}).filter(([id, e]) => !take(e, 'echo', id))),
    sonatas: Object.fromEntries(Object.entries(sonatas ?? {}).filter(([id, e]) => !take(e, 'set', id))) }),
  // one unit per team slot: the build that seat wears, as indexTeammateBuilds resolves it (its resonator, layout and
  // outfit), so a build added for one team moves no other team's scenarios. nothing reads the provenance note
  'teammates.json': ({ resonators, source: _source, ...rest }, take) => {
    for (const [resonatorId, { builds }] of Object.entries(resonators ?? {})) {
      for (const { outfits, ...layout } of builds) {
        for (const { teams, ...outfit } of outfits) for (const slot of teams) take({ resonatorId, ...layout, ...outfit }, 'teammates', slot)
      }
    }
    return rest
  },
  'scenarios.json': ({ resonators, teams, ...rest }, take) => ({ ...rest,
    resonators: Object.fromEntries(Object.entries(resonators ?? {}).filter(([id, e]) => !take(e, 'selection', id))),
    teams: Object.fromEntries(Object.entries(teams ?? {}).filter(([id, e]) => !take(e, 'selection-team', id))) }),
  'actions.json': ({ plans, ...rest }, take) => ({ ...rest,
    plans: Object.fromEntries(Object.entries(plans ?? {}).filter(([id, e]) => !take(e, 'plan', id))) }),
  // the scenario list is one def per scenario. excluded are the id, file hashes and version labels, which do not affect
  // a result, and the derived files (offline anchors, units.json), so a packaged folder hashes as its source. the
  // null refs entry stays, for equal hashes with published rulesets
  'manifest.json': ({ scenarios, id: _id, hashes: _hashes, gameVer: _gameVer, engineVer: _engineVer, rotationVer: _rotationVer,
    ...rest }, take) => ({ ...rest,
    files: (({ anchors: _anchors, units: _units, ...files }) => files)({ ...rest.files, refs: null,
      ...(rest.files?.recipes?.endsWith('/') ? { recipes: 'actions.json' } : {}) }), scenarios: (scenarios ?? []).filter((def) => !take(def, 'def', def.id.slice(def.id.indexOf(':') + 1))) }),
}

// kinds with entities only for ids in a catalog; other kinds take every id in the file
const CATALOGS = { resonator: 'data/resonators/catalog.json', weapon: 'data/weapons/catalog.json',
  echo: 'data/echoes/catalog.json', set: 'data/sonata/sets.json' }

// every unit of a package: Map<unit, hash>. `manifest` is the parsed manifest.json, and `files` maps each package
// path to its text (a Buffer is read as utf8), as from readRulesetFolder and assembleRuleset
export function packageUnits({ manifest, files }) {
  const strip = (text) => text.replaceAll(manifest.id, '<ruleset>')
  // offline anchors, units and the refs entry are derived from these inputs and are not units
  const results = [manifest.files?.refs, manifest.files?.anchors, manifest.files?.units].filter(Boolean)
  const paths = [...files.keys()].filter((path) => path.endsWith('.json'))
    .filter((path) => !results.some((result) => path === result || path.startsWith(result))).sort()
  const text = (path) => { const value = files.get(path); return strip(Buffer.isBuffer(value) ? value.toString('utf8') : String(value)) }
  const known = {}
  for (const [kind, path] of Object.entries(CATALOGS)) {
    known[kind] = new Set(files.has(path) ? JSON.parse(text(path)).map((e) => String(e.id)) : [])
  }
  const damageOwner = files.has('data/resonators/damage-entries.json')
    ? new Map(JSON.parse(text('data/resonators/damage-entries.json')).map((e) => [String(e.id), String(e.resonatorId)]))
    : new Map()
  const ctx = { featureOwner(id) { const n = /^damage:(\d+)/.exec(id)?.[1]; return n ? (known.resonator.has(n) ? n : damageOwner.get(n)) : undefined } }

  const pieces = new Map()
  const add = (unit, part) => { if (!pieces.has(unit)) pieces.set(unit, []); pieces.get(unit).push(part) }
  // a folder of plans (actions/<team>.json) hashes as a single actions.json: each plan is a plan:<team> part, and the
  // rest of the file ({ schema, plans: {} }) is shared
  const planFolder = manifest.files?.recipes?.endsWith('/') ? manifest.files.recipes : null
  const units = new Map()
  const addPlan = (id, plan) => {
    const unit = `plan:${id}`
    const part = `actions.json ${canonical(actionPlanForHash(plan))}`
    // a plan is the only content of its unit; the expanded data is released after hashing
    if (planFolder && files.has('actions.json')) add(unit, part)
    else units.set(unit, sha(part))
  }
  if (planFolder) add('shared:actions.json', canonical({ schema: 1, plans: {} }))
  for (const path of paths) {
    if (planFolder && path.startsWith(planFolder) && !path.slice(planFolder.length).includes('/')) {
      addPlan(path.slice(planFolder.length).replace(/\.json$/, ''), JSON.parse(text(path)))
      continue
    }
    const split = SPLIT[path]
    if (split) {
      const rest = split(JSON.parse(text(path)), (entry, kind, id) => {
        if (!kind || id == null) return false
        if (CATALOGS[kind] && !known[kind].has(String(id))) return false
        if (kind === 'plan') addPlan(id, entry)
        else add(`${kind}:${id}`, `${path} ${canonical(entry)}`)
        return true
      }, ctx)
      add(`shared:${path}`, canonical(rest))
      continue
    }
    const dir = ENTITY_DIRS.find(([prefix]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
    const id = dir && path.slice(dir[0].length).replace(/\.json$/, '')
    if (dir && known[dir[1]].has(id)) add(`${dir[1]}:${id}`, `${path} ${sha(text(path))}`)
    else add(`shared:${path}`, sha(text(path)))
  }
  for (const [unit, parts] of pieces) units.set(unit, sha(parts.sort().join('\n')))
  return new Map([...units].sort(([a], [b]) => a.localeCompare(b)))
}

async function listFiles(dir, root = dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await listFiles(path, root))
    else if (entry.name.endsWith('.json')) out.push(relative(root, path))
  }
  return out.sort()
}

// every unit of a ruleset folder on disk: Map<unit, hash>
export async function rulesetUnits(folder) {
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'))
  const files = new Map()
  for (const path of await listFiles(folder)) files.set(path, await readFile(join(folder, path), 'utf8'))
  return packageUnits({ manifest, files })
}

// the units that differ between two unit maps, including a unit in only one
export function changedUnits(before, after) {
  const changed = new Set()
  for (const [unit, hash] of after) if (before.get(unit) !== hash) changed.add(unit)
  for (const unit of before.keys()) if (!after.has(unit)) changed.add(unit)
  return changed
}

// a value's hash, for records without a file (a policy entry, a set of read units)
export const hashValue = (value) => sha(canonical(value))
