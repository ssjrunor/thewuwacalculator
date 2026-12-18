/*
  Author: Runor Ewhro
  description: derives the gitignored game data files (core and picker catalogs, per-id bundles, manifests, summaries)
               from the tracked sources in public/data. runs before dev, builds, tests and ruleset builds, and writes
               only files whose contents changed.
*/

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sourceManifest } from './buildSourceManifest.mjs'
import { weaponCoreCatalog } from './buildWeaponCoreCatalog.mjs'

const dataDir = fileURLToPath(new URL('../../public/data/', import.meta.url))

// worker calculations need control/trace semantics, not skill prose or tables.
function runtimeDetails(detail) {
  if (!detail) return null
  const stripped = JSON.parse(JSON.stringify(detail, (key, value) =>
    ['body', 'desc', 'description', 'keywords', 'descriptionKeywords', 'param'].includes(key) ? undefined : value))
  stripped.skillsByTab = Object.fromEntries(Object.keys(detail.skillsByTab).map((tab) => [tab, {
    name: detail.skillsByTab[tab].name, desc: '', param: [], multipliers: [],
  }]))
  return stripped
}

function pickerCatalog(catalog) {
  return catalog.map((seed) => {
    const metadata = { ...seed }
    delete metadata.baseStatsByLevel
    delete metadata.traceNodes
    return metadata
  })
}

function enemySummary(enemies) {
  return Object.fromEntries(enemies.flatMap((entry) => {
    const id = String(entry.Id ?? entry.id ?? '').trim()
    const name = String(entry.Name ?? entry.name ?? '').trim()
    const enemyClass = Number(entry.Class ?? entry.class ?? 0)
    if (!id || !name || ![1, 2, 3, 4].includes(enemyClass)) return []
    const rawElement = entry.Element ?? entry.element
    const rawId = typeof rawElement === 'object' && rawElement !== null
      ? rawElement.Id ?? rawElement.id
      : rawElement
    const element = rawId == null || rawId === '' ? NaN : Number(rawId)
    return [[id, {
      name,
      element: Number.isInteger(element) && element >= 0 && element <= 6 ? element : null,
    }]]
  }))
}

// the write is atomic, so a dev server or a second run never reads a partial file
async function writeJson(file, value) {
  const json = JSON.stringify(value)
  if (json === await readFile(file, 'utf8').catch(() => null)) return 0
  const temporary = `${file}.${process.pid}.tmp`
  await writeFile(temporary, json)
  await rename(temporary, file)
  return 1
}

// writes one file per id and removes the files of ids no longer in the data
async function writeBundles(dir, bundles) {
  await mkdir(dir, { recursive: true })
  const kept = new Set(bundles.map(([id]) => `${id}.json`))
  for (const name of await readdir(dir)) if (name.endsWith('.json') && !kept.has(name)) await rm(join(dir, name))
  const written = await Promise.all(bundles.map(([id, value]) => writeJson(join(dir, `${id}.json`), value)))
  return written.reduce((sum, count) => sum + count, 0)
}

async function buildMode(root) {
  const read = (path) => readFile(join(root, path), 'utf8').then(JSON.parse)
  const [sources, damageEntries, details, catalog, weapons, weaponSources, enemies, enemySources, echoSources, sets] = await Promise.all([
    'resonators/sources.json', 'resonators/damage-entries.json', 'resonators/details.json', 'resonators/catalog.json',
    'weapons/catalog.json', 'weapons/sources.json', 'enemies/catalog.json', 'enemies/sources.json', 'echoes/sources.json',
    'sonata/effects.json',
  ].map(read))
  const resonators = sources.map((source) => {
    const id = source.source.id
    return [id, {
      source: { ...source, damageEntries: damageEntries.filter((entry) => entry.resonatorId === id) },
      details: details[id] ?? null,
      seed: catalog.find((entry) => entry.id === id),
    }]
  })
  const counts = await Promise.all([
    writeJson(join(root, 'source-manifest.json'), sourceManifest([...sources, ...echoSources, ...enemySources, ...weaponSources], sets)),
    writeJson(join(root, 'resonators/picker-catalog.json'), pickerCatalog(catalog)),
    writeJson(join(root, 'resonators/feature-ids.json'),
      sources.flatMap((source) => (source.features ?? []).map((feature) => feature.id))),
    writeBundles(join(root, 'resonators/worker-bundles'), resonators),
    writeBundles(join(root, 'resonators/runtime-bundles'),
      resonators.map(([id, bundle]) => [id, { ...bundle, details: runtimeDetails(bundle.details) }])),
    writeJson(join(root, 'weapons/core-catalog.json'), weaponCoreCatalog(weapons)),
    writeBundles(join(root, 'weapons/runtime-bundles'), weapons.map((weapon) => [weapon.id, {
      weapon: { ...weapon, passive: { name: weapon.passive.name, desc: '', params: [] } },
      source: weaponSources.find((source) => source.source.id === weapon.id) ?? null,
    }])),
    writeJson(join(root, 'enemies/summary.json'), enemySummary(enemies)),
  ])
  return counts.reduce((sum, count) => sum + count, 0)
}

export async function buildGameData() {
  let written = 0
  for (const mode of ['beta', 'live']) written += await buildMode(join(dataDir, mode))
  if (written) console.log(`game data: ${written} files written`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildGameData()
