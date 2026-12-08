/*
  Author: Runor Ewhro
  description: a ruleset package as content-hashed units, the one place that says which data a result read. every
               entity gets one unit gathered from every file that contains a piece of it: resonator:<id>, weapon:<id>,
               echo:<id>, set:<id>, plan:<team>, teammates:<resonator>, selection:<resonator>, selection-team:<team>
               and def:<resonator:team:weapon>. whatever no entity owns stays in shared:<path>, which every result
               reads. the ruleset's own id is taken out of every text, so two rulesets that agree on a unit hash it
               alike. every tool that scopes work by data reads these: anchorgen records each case's units, a package
               includes them (units.json), a rollout compares a score's units, and a scenario's data fingerprint is
               the hash of the units it reads (fingerprint.mjs).
*/

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { actionPlanForHash } from '../../../../src/domain/rotationActions/timelines.ts'

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 24)

// whether JSON.stringify writes a value exactly as canonical does: every object's keys already strictly ascending as
// listed (an object lists index keys first, so one whose keys sort otherwise fails), no undefined array entries and
// nothing that converts itself. most package values were read from sorted text and pass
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

// canonical json: sorted keys, so key order never changes a hash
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

// files whose entries belong to entities: split(value, take) passes each entry to take(entry, kind, id), which stores
// it when the entity is known, and returns the rest of the file, which stays shared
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
  'interpreter/characters/index.json': ({ rulesets, ...rest }, take) => ({ ...rest,
    rulesets: Object.fromEntries(Object.entries(rulesets ?? {}).filter(([id, e]) => !take(e, 'resonator', id))) }),
  'interpreter/gear/triggers.json': ({ weapons, echoes, sonatas, ...rest }, take) => ({ ...rest,
    weapons: Object.fromEntries(Object.entries(weapons ?? {}).filter(([id, e]) => !take(e, 'weapon', id))),
    echoes: Object.fromEntries(Object.entries(echoes ?? {}).filter(([id, e]) => !take(e, 'echo', id))),
    sonatas: Object.fromEntries(Object.entries(sonatas ?? {}).filter(([id, e]) => !take(e, 'set', id))) }),
  'teammates.json': ({ resonators, ...rest }, take) => ({ ...rest,
    resonators: Object.fromEntries(Object.entries(resonators ?? {}).filter(([id, e]) => !take(e, 'teammates', id))) }),
  'scenarios.json': ({ resonators, teams, ...rest }, take) => ({ ...rest,
    resonators: Object.fromEntries(Object.entries(resonators ?? {}).filter(([id, e]) => !take(e, 'selection', id))),
    teams: Object.fromEntries(Object.entries(teams ?? {}).filter(([id, e]) => !take(e, 'selection-team', id))) }),
  'actions.json': ({ plans, ...rest }, take) => ({ ...rest,
    plans: Object.fromEntries(Object.entries(plans ?? {}).filter(([id, e]) => !take(e, 'plan', id))) }),
  // the scenario list is one def per scenario. the id, file hashes and version labels say nothing about a
  // result: the code a result ran is checked by running it, not by the label a ruleset carries. the result
  // files (refs, offline anchors, units.json) are outputs: a packaged folder hashes as the one it was packaged from
  'manifest.json': ({ scenarios, id: _id, hashes: _hashes, gameVer: _gameVer, engineVer: _engineVer, rotationVer: _rotationVer,
    ...rest }, take) => ({ ...rest,
    files: (({ anchors: _anchors, units: _units, ...files }) => files)({ ...rest.files, refs: null,
      ...(rest.files?.recipes?.endsWith('/') ? { recipes: 'actions.json' } : {}) }), scenarios: (scenarios ?? []).filter((def) => !take(def, 'def', def.id.slice(def.id.indexOf(':') + 1))) }),
}

// kinds whose entities exist only when a catalog names them; the others are whatever the file says
const CATALOGS = { resonator: 'data/resonators/catalog.json', weapon: 'data/weapons/catalog.json',
  echo: 'data/echoes/catalog.json', set: 'data/sonata/sets.json' }

// every unit of a package: Map<unit, hash>. `manifest` is the parsed manifest.json and `files` maps each package path
// to its text (a Buffer reads as utf8), as readRulesetFolder and assembleRuleset return them
export function packageUnits({ manifest, files }) {
  const strip = (text) => text.replaceAll(manifest.id, '<ruleset>')
  // reference values and offline anchors are results over these inputs, not inputs: never a unit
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
  // a folder of plans (actions/<team>.json) hashes as a single actions.json would: each plan a plan:<team> piece
  // under that name, and what is left of the file ({ schema, plans: {} }) shared
  const planFolder = manifest.files?.recipes?.endsWith('/') ? manifest.files.recipes : null
  const units = new Map()
  const addPlan = (id, plan) => {
    const unit = `plan:${id}`
    const part = `actions.json ${canonical(actionPlanForHash(plan))}`
    // a plan is the only piece of its unit; the expanded data is released after hashing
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

// the units two unit maps disagree on, a unit present in only one included
export function changedUnits(before, after) {
  const changed = new Set()
  for (const [unit, hash] of after) if (before.get(unit) !== hash) changed.add(unit)
  for (const unit of before.keys()) if (!after.has(unit)) changed.add(unit)
  return changed
}

// a value's hash, for records that are not files (a policy entry, a set of read units)
export const hashValue = (value) => sha(canonical(value))

// units every result reads: the ones no entity owns
export const sharedUnit = (unit) => unit.startsWith('shared:') || unit.startsWith('enemy:')
