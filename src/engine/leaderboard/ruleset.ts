/*
  Author: Runor Ewhro
  description: opens a published ruleset: checks the manifest against its published hash, and every file by byte count
               and sha-256 before decoding. refuses a ruleset built for another engine or generator version.
*/

import { scenarioKey, scenarioParts, type RulesetManifest, type ScenarioAnchorsFile, type ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { ActionPlan } from '@/domain/rotationActions/types'
import { assertActionPlan } from '@/domain/rotationActions/actionPlan'
import { canonicalJson, sha256Hex } from '@/domain/leaderboard/canonical'
import { indexTeammateBuilds, type ResolvedTeammate, type TeammateBuildsFile } from './teammateBuilds'
import { LEADERBOARD_ENGINE_VER, ROTATION_GEN_VER } from './version'
import { hasScoringData } from './coverage'
import { planSlices } from './planSlices'

// reads one file of a ruleset by its path relative to the ruleset root; null when absent
export interface RulesetFiles {
  read(path: string): Promise<Uint8Array<ArrayBuffer> | null>
}

export class RulesetError extends Error {
  readonly code: 'missing' | 'hash_mismatch' | 'manifest' | 'version'

  constructor(code: RulesetError['code'], message: string) {
    super(message)
    this.name = 'RulesetError'
    this.code = code
  }
}

export interface OpenedRuleset {
  manifest: RulesetManifest
  manifestSha256: string
  defs: ScenarioDef[]
  defById: Map<string, ScenarioDef>
  // a team's action plan, read and verified on first use and parsed into a fresh copy on every call
  plan(teamId: string): Promise<ActionPlan | undefined>
  teammates: Map<string, ResolvedTeammate>
  // a scenario's offline anchors, or null when the ruleset has none for it
  anchorsFor(scenarioId: string): Promise<ScenarioAnchorsFile | null>
  // the package's unit hashes, or null without units
  units(): Promise<ReadonlyMap<string, string> | null>
  // the rotation generator's code hash the package was made with (units.json), or null
  generatorSha(): Promise<string | null>
  // game data json by logical path (`weapons/catalog`)
  gameData(path: string): Promise<unknown>
  // rotation generator data json by logical path (`characters/index`)
  interpretationData(path: string): Promise<unknown>
  // serves the app's game data requests (`/data/<mode>/<file>`) from the snapshot
  gameDataReader(url: string): Promise<Response>
  // identifies the game data snapshot: rulesets with equal fingerprints load identical data
  gameDataFingerprint: string
  // starts reading these files (ruleset paths, skipping ones missing from the package), so later reads of them share
  // the pending requests (scenarioFiles)
  prefetch(paths: readonly string[]): void
}

// how long a file's verified bytes are cached after its read, for a second reader (the app's game data reader and the
// interpreter's json both read some files, a second apart) and for prefetched reads. short, because the parsed copies
// are retained
const RAW_KEEP_MS = 10_000

// the files a scoring session reads besides the game data's own (createInterpreterEnvironment), which otherwise wait
// for the game data
export function sessionFiles(manifest: Pick<RulesetManifest, 'files'>): string[] {
  const interpreter = manifest.files.interpreter.replace(/\/?$/, '/')
  return [`${interpreter}characters/index.json`, `${interpreter}gear/triggers.json`]
}

// the files read by scoring a scenario, besides the session's: its team's plan, its members' rotation rules and
// runtime data, its weapons' runtime data, and its offline anchors, prefetched together because each read otherwise
// waits for the one before. paths follow src/data/gameData's layout, and missing ones are skipped
export function scenarioFiles(ruleset: Pick<OpenedRuleset, 'manifest' | 'teammates'>, def: ScenarioDef): string[] {
  const { files } = ruleset.manifest
  const data = files.gameData.replace(/\/?$/, '/')
  const interpreter = files.interpreter.replace(/\/?$/, '/')
  const weapons = new Set([def.weapon.id])
  for (const member of def.members) {
    const teammate = member.teamSlot ? ruleset.teammates.get(member.teamSlot) : undefined
    if (teammate) weapons.add(teammate.weapon.id)
  }
  return [
    ...files.recipes.endsWith('/') ? [`${files.recipes}${def.teamId}.json`] : [],
    ...def.members.flatMap((member) => [`${interpreter}characters/${member.resonatorId}.json`,
      `${data}resonators/runtime-bundles/${member.resonatorId}.json`]),
    ...[...weapons].map((id) => `${data}weapons/runtime-bundles/${id}.json`),
    ...[anchorsPath(ruleset.manifest, def.id) ?? []].flat(),
  ]
}

// the versions this code can score, compared with the ruleset's
function rulesetVersionIssues(manifest: Pick<RulesetManifest, 'engineVer' | 'rotationVer'>): string[] {
  const issues: string[] = []
  if (manifest.engineVer !== LEADERBOARD_ENGINE_VER) issues.push(`engine ${manifest.engineVer}, scorer ${LEADERBOARD_ENGINE_VER}`)
  if (manifest.rotationVer !== ROTATION_GEN_VER) issues.push(`rotation ${manifest.rotationVer}, scorer ${ROTATION_GEN_VER}`)
  return issues
}

const decoder = new TextDecoder()

// verify the published manifest and expose hash-checked JSON readers with retryable promise caches; the manifest is
// checked against the hash recorded at publish
async function readManifest(files: RulesetFiles, expectedSha256: string | undefined): Promise<{ manifest: RulesetManifest; sha256: string }> {
  const bytes = await files.read('manifest.json')
  if (!bytes) throw new RulesetError('missing', 'ruleset has no manifest.json')
  const sha256 = await sha256Hex(bytes)
  if (expectedSha256 && sha256 !== expectedSha256) {
    throw new RulesetError('hash_mismatch', `manifest.json hashes ${sha256}, expected ${expectedSha256}`)
  }
  const manifest = JSON.parse(decoder.decode(bytes)) as RulesetManifest
  if (manifest.schema !== 1 || !Array.isArray(manifest.scenarios) || !manifest.hashes) {
    throw new RulesetError('manifest', 'unsupported ruleset manifest')
  }
  return { manifest, sha256 }
}

// a file listed in the manifest, with its byte count and sha-256 checked before decoding
async function verifiedRead(files: RulesetFiles, manifest: RulesetManifest, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const expected = manifest.hashes[path]
  if (!expected) throw new RulesetError('missing', `${path} is not part of ruleset ${manifest.id}`)
  const bytes = await files.read(path)
  if (!bytes) throw new RulesetError('missing', `${path} is missing from ruleset ${manifest.id}`)
  if (bytes.byteLength !== expected.bytes || await sha256Hex(bytes) !== expected.sha256) {
    throw new RulesetError('hash_mismatch', `${path} does not match ruleset ${manifest.id}`)
  }
  return bytes
}

type UnitsFile = { generator?: string; units: Record<string, string> }

const unitsMap = (file: UnitsFile): ReadonlyMap<string, string> => new Map(Object.entries(file.units))

// a published ruleset's unit hashes alone, without opening it (any engine version); null without units
export async function readRulesetUnits(files: RulesetFiles, expectedManifestSha256: string): Promise<ReadonlyMap<string, string> | null> {
  const { manifest } = await readManifest(files, expectedManifestSha256)
  const path = manifest.files.units
  return path ? unitsMap(JSON.parse(decoder.decode(await verifiedRead(files, manifest, path))) as UnitsFile) : null
}

export async function openRuleset(files: RulesetFiles, options: {
  // the manifest hash recorded when the ruleset was published
  expectedManifestSha256?: string
  // refuse a ruleset built for another engine or generator version (default true)
  checkVersions?: boolean
} = {}): Promise<OpenedRuleset> {
  const { manifest, sha256: manifestSha256 } = await readManifest(files, options.expectedManifestSha256)
  if (options.checkVersions ?? true) {
    const issues = rulesetVersionIssues(manifest)
    if (issues.length) throw new RulesetError('version', `ruleset ${manifest.id} was built for another scorer: ${issues.join('; ')}`)
  }

  const cache = new Map<string, Promise<unknown>>()
  // one read of a file at a time, with its bytes cached for RAW_KEEP_MS; a failed read is dropped immediately
  const raw = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()
  const readVerified = (path: string): Promise<Uint8Array<ArrayBuffer>> => {
    let entry = raw.get(path)
    if (!entry) {
      const read = verifiedRead(files, manifest, path)
      raw.set(path, entry = read)
      read.then(() => {
        const timer = setTimeout(() => { if (raw.get(path) === read) raw.delete(path) }, RAW_KEEP_MS) as unknown as { unref?: () => void }
        // node: a cached file's timer does not delay process exit
        timer.unref?.()
      }, () => { if (raw.get(path) === read) raw.delete(path) })
    }
    return entry
  }
  // cache the in-flight decode promise by snapshot path; failed reads are removed for a later retry
  const json = (path: string): Promise<unknown> => {
    let entry = cache.get(path)
    if (!entry) {
      entry = readVerified(path).then((bytes) => JSON.parse(decoder.decode(bytes)))
      // a failed read is not cached, so a retry reads again
      entry.catch(() => cache.delete(path))
      cache.set(path, entry)
    }
    return entry
  }

  const teammatesFile = await (json(manifest.files.teammates) as Promise<TeammateBuildsFile>)
  // a folder of plans (`actions/`, one file per team) reads only the requested team's file; a single actions file is
  // read once and sliced per team, because plans are most of a ruleset's bytes. a plan stays as json bytes and is
  // parsed into a new copy per request
  const planBytes = new Map<string, Promise<Uint8Array | undefined>>()
  const recipes = manifest.files.recipes
  let sliced: Promise<Map<string, Uint8Array>> | null = null
  const bytesOf = (teamId: string): Promise<Uint8Array | undefined> => {
    let entry = planBytes.get(teamId)
    if (!entry) {
      entry = recipes.endsWith('/')
        ? (manifest.hashes[`${recipes}${teamId}.json`] ? readVerified(`${recipes}${teamId}.json`) : Promise.resolve(undefined))
        : (sliced ??= readVerified(recipes).then(planSlices)).then((slices) => slices.get(teamId))
      entry.catch(() => { planBytes.delete(teamId); if (!recipes.endsWith('/')) sliced = null })
      planBytes.set(teamId, entry)
    }
    return entry
  }
  const plan = async (teamId: string): Promise<ActionPlan | undefined> => {
    const bytes = await bytesOf(teamId)
    return bytes ? assertActionPlan(JSON.parse(decoder.decode(bytes))) : undefined
  }
  const unitsFile = () => manifest.files.units ? json(manifest.files.units) as Promise<UnitsFile> : Promise.resolve(null)

  const dataRoot = manifest.files.gameData.replace(/\/?$/, '/')
  const interpreterRoot = manifest.files.interpreter.replace(/\/?$/, '/')
  const urlPrefix = `/data/${manifest.dataMode}/`
  // fingerprint only game-data files and the mode; rulesets with identical calculation inputs can share one process
  const gameDataHashes = Object.fromEntries(Object.entries(manifest.hashes).filter(([path]) => path.startsWith(dataRoot)))

  return {
    manifest,
    manifestSha256,
    defs: manifest.scenarios,
    defById: new Map(manifest.scenarios.map((def) => [def.id, def])),
    plan,
    teammates: indexTeammateBuilds(teammatesFile),
    async anchorsFor(scenarioId) {
      const path = anchorsPath(manifest, scenarioId)
      return path && manifest.hashes[path] ? json(path) as Promise<ScenarioAnchorsFile> : null
    },
    async units() {
      const file = await unitsFile()
      return file ? unitsMap(file) : null
    },
    async generatorSha() {
      return (await unitsFile())?.generator ?? null
    },
    gameData: (path) => json(`${dataRoot}${path}.json`),
    interpretationData: (path) => json(`${interpreterRoot}${path}.json`),
    async gameDataReader(url) {
      const path = url.split(/[?#]/)[0]
      if (!path.startsWith(urlPrefix)) return new Response(`not ${manifest.dataMode} game data: ${url}`, { status: 404 })
      const file = `${dataRoot}${decodeURIComponent(path.slice(urlPrefix.length))}`
      if (!manifest.hashes[file]) return new Response(`not in ruleset ${manifest.id}: ${file}`, { status: 404 })
      return new Response(await readVerified(file), { headers: { 'content-type': 'application/json' } })
    },
    gameDataFingerprint: await sha256Hex(canonicalJson({ mode: manifest.dataMode, files: gameDataHashes })),
    prefetch(paths) {
      // drop a failed prefetch (readVerified); the read that needs the file tries again and throws there
      for (const path of paths) if (manifest.hashes[path]) readVerified(path).catch(() => undefined)
    },
  }
}

// where a scenario's offline anchors are in a package (anchors/<resonator>/<team>-<weapon>.json); null without an
// anchors folder
export function anchorsPath(manifest: Pick<RulesetManifest, 'files'>, scenarioId: string): string | null {
  const folder = manifest.files.anchors
  if (!folder) return null
  const { resonatorId, teamId, weaponId } = scenarioParts(scenarioKey(scenarioId))
  return `${folder.replace(/\/?$/, '/')}${resonatorId}/${teamId}-${weaponId}.json`
}

// verified scenarios missing a packaged offline anchor file
export function scenariosWithoutAnchors(manifest: Pick<RulesetManifest, 'files' | 'hashes' | 'scenarios'>): string[] {
  return manifest.scenarios.filter((def) => hasScoringData(def)).map((def) => def.id)
    .filter((id) => { const path = anchorsPath(manifest, id); return !path || !manifest.hashes[path] })
}
