/*
  Author: Runor Ewhro
  description: the leaderboard's code and data hashes.
*/

// code: scorerBundleHash, generatorBundleHash and codeHash hash code without comments, whitespace and types. an equal
//   hash means the same code; for a different one, running the new code on stored work (lb verify, anchorgen probes)
//   finds what changed
// data: scenarioDataFingerprints hashes the units (units.mjs) each scenario reads (scoreReads.ts scenarioReads)
// rulesetFingerprint hashes the whole package with the scorer, and a rollout to an equal one is refused

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { build, transform } from 'esbuild'
import { loadEngine, rulesetJson } from './engine.mjs'
import { canonical, packageUnits } from './units.mjs'

const service = resolve(import.meta.dirname, '../..')
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

// the exports that turn a build into a score, bundled as in the scorer, with paths relative to the service so every
// checkout hashes the same
export const SCORING_EXPORTS = ['openRuleset', 'openScoringSession', 'scoreScenarioGroup', 'scenarioProgramSha', 'offlineAnchorExecutor',
  'programShelf', 'buildScore', 'anchorStateFor', 'scenarioReads', 'cardBuildStats']

// bundle options shared by every code hash; minifyWhitespace drops comments, so comment edits leave the hashes
// unchanged
const bundleOptions = (contents) => ({
  stdin: { contents, resolveDir: service },
  absWorkingDir: service, alias: { '@': resolve(service, '../../src') },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent', legalComments: 'none', minifyWhitespace: true,
})

const SCORING_ENTRY = `export { ${SCORING_EXPORTS.join(', ')} } from '@/engine/leaderboard'`

// the scorer's code identity
export async function scorerBundleHash() {
  const result = await build(bundleOptions(SCORING_ENTRY))
  return sha256(result.outputFiles[0].contents)
}

// the rotation generator's code identity, stored with each rotation it generates (rotationStore.ts)
export async function generatorBundleHash() {
  const result = await build(bundleOptions(`export { interpretTeamActions, createInterpreterEnvironment } from '@/engine/rotationGen'`))
  return sha256(result.outputFiles[0].contents)
}

const LOADERS = { '.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.jsx': 'jsx' }

// a source file's code without comments, whitespace or types (esbuild transform); other files as stored
export async function codeOf(path) {
  const text = await readFile(path)
  const loader = LOADERS[extname(path)]
  if (!loader) return text
  return (await transform(text.toString('utf8'), { loader, minifyWhitespace: true, legalComments: 'none' })).code
}

// the hash of a list of source files (absolute paths), each named by `label(path)`, unchanged by edits to comments,
// whitespace or types
export async function codeHash(paths, label = (path) => path) {
  const parts = []
  for (const path of [...paths].sort()) parts.push(`${label(path)} ${sha256(await codeOf(path))}`)
  return sha256(parts.join('\n')).slice(0, 24)
}

// the manifest's file list without the files derived from the rest (offline anchors, units) and the always-null
// reference file
function withoutResults({ anchors: _anchors, units: _units, refs: _refs, ...files }) {
  return files
}

// a package fingerprint from { manifest, files } as returned by readRulesetFolder or assembleRuleset, equal for a
// package on disk and the same one just assembled. excludes the files derived after assembly (offline anchors, units)
// and the null refs entry
export async function rulesetFingerprint({ manifest, files }, scorer) {
  const strip = (text) => text.replaceAll(manifest.id, '<ruleset>')
  // exclude the id, file hashes, game version label and anchor policy, which do not affect scoring; canonical json
  // makes the hash independent of key order
  const { id: _id, hashes: _hashes, gameVer: _gameVer, anchorPolicy: _anchorPolicy, ...rest } = manifest
  const parts = [`scorer ${scorer ?? await scorerBundleHash()}`,
    `manifest ${sha256(strip(rulesetJson({ ...rest, files: withoutResults(rest.files) })))}`]
  const anchors = manifest.files?.anchors
  const units = manifest.files?.units
  for (const path of [...files.keys()].filter((p) => p !== 'manifest.json' && p !== units && !(anchors && p.startsWith(anchors))).sort()) {
    const value = files.get(path)
    parts.push(`${path} ${sha256(strip(Buffer.isBuffer(value) ? value.toString('utf8') : String(value)))}`)
  }
  return sha256(parts.join('\n'))
}

let readsEngine = null
const engine = () => readsEngine ??= loadEngine(['openRuleset', 'scenarioReads', 'catalogDeps', 'isSharedUnit', 'SHARED_UNITS'])

// each scenario's data fingerprint, by scenario id without the ruleset ('<resonator>:<team>:<weapon>'): the hash of
// every unit it reads for all builds (its def, plan, selections, members, the scenario weapon, its teammates' gear
// and every shared unit), from scenarioReads without scored gear. a build's own echoes and sets are compared per
// score (leaderboard/scorer/reuse.ts readsHold). `pkg` is { manifest, files } as from readRulesetFolder, and teammate echoes
// resolve from the package's echo catalog, without bound game data
export async function scenarioDataFingerprints(pkg) {
  const { openRuleset, scenarioReads, catalogDeps, isSharedUnit, SHARED_UNITS } = await engine()
  const units = packageUnits(pkg)
  const encoder = new TextEncoder()
  const text = (path) => { const value = pkg.files.get(path); return value == null ? null : Buffer.isBuffer(value) ? value.toString('utf8') : String(value) }
  const ruleset = await openRuleset({ read: async (path) => { const value = text(path); return value == null ? null : encoder.encode(value) } },
    { checkVersions: false })
  const deps = catalogDeps(JSON.parse(text('data/echoes/catalog.json') ?? '[]'))
  const shared = [...units].filter(([unit]) => isSharedUnit(unit))
  const result = {}
  for (const def of ruleset.defs) {
    const reads = scenarioReads(def, ruleset.teammates, deps, [])
    const pairs = reads.flatMap((unit) => unit === SHARED_UNITS ? shared : [[unit, units.get(unit) ?? null]])
    result[def.id.slice(def.id.indexOf(':') + 1)] = sha256(canonical(pairs))
  }
  return result
}
