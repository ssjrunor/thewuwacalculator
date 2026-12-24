/*
  Author: Runor Ewhro
  description: the scorer's reads and writes in a worker isolate: one scoring session per ruleset from LB_DATA, and
               stored rotations keyed by the deployed generator and its namespace (program_namespaces). program writes
               finish after an invocation delivers its results.
*/

import {
  offlineAnchorExecutor, openRuleset, openScoringSession, programShelf, scenarioFiles, sessionFiles, type RotationExecutor,
  type RotationGenerator, type RotationStore, type RulesetFiles, type ScenarioScoringContext, type ScoringSession,
} from '@lb/scoring'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { getRuleset } from '../db/rulesets.ts'
import type { ScorerEnv } from '../../env.ts'
import type { ReuseMessage } from '../shared/messages.ts'
import { gunzipText, gzipText } from '../../platform/shared/codec.ts'
import { rotationKey, rulesetKey, rulesetObject } from '../shared/r2.ts'
import type { ReuseOutcome } from './reuse.ts'

// the scorer's dependencies beyond the bindings, substituted by tests; a substituted executor or generator also
// disables the local scorer and the pool
export interface ScorerServices {
  execute?: RotationExecutor
  // a substituted generator neither reads nor stores programs, because its output differs from the real generator's
  generate?: RotationGenerator
  // a rollout's reuse decision (reuse.ts reuseCells)
  reuse?: (env: ScorerEnv, message: ReuseMessage) => Promise<ReuseOutcome>
}

export const substituted = (services: ScorerServices) => !!services.execute || !!services.generate

// a ruleset's files in the form the engine reads: the manifest first (openRuleset), whose hashes then address every
// other file
export function bucketFiles(bucket: R2Bucket, rulesetId: string): RulesetFiles {
  const decoder = new TextDecoder()
  let manifest: Promise<Pick<RulesetManifest, 'hashes'> | null> | null = null
  const manifestBytes = async () => {
    const object = await bucket.get(rulesetKey(rulesetId, 'manifest.json'))
    return object ? new Uint8Array(await object.arrayBuffer()) : null
  }
  const parsed = (bytes: Uint8Array | null) => bytes ? JSON.parse(decoder.decode(bytes)) as RulesetManifest : null
  return {
    async read(path) {
      if (path === 'manifest.json') {
        const bytes = await manifestBytes()
        manifest = Promise.resolve(parsed(bytes))
        return bytes
      }
      const object = await rulesetObject(bucket, rulesetId, path, await (manifest ??= manifestBytes().then(parsed)))
      return object ? new Uint8Array(await object.arrayBuffer()) : null
    },
  }
}

// in-flight and loaded sessions by ruleset, shared by every message of the isolate
const sessions = new Map<string, Promise<ScoringSession>>()

// a ruleset's scoring session. in a fresh isolate, the manifest is read first, and the files of the session and
// `scenarioId` are then read in parallel (ruleset.ts prefetch)
export function loadScoringSession(env: ScorerEnv, rulesetId: string, scenarioId?: string): Promise<ScoringSession> {
  let session = sessions.get(rulesetId)
  if (!session) {
    session = (async () => {
      const row = await getRuleset(env.DB, rulesetId)
      if (!row) throw new Error(`ruleset ${rulesetId} is not published`)
      // the published database hash authenticates the manifest before individual file hashes are checked
      const ruleset = await openRuleset(bucketFiles(env.LB_DATA, rulesetId), { expectedManifestSha256: row.manifest_sha256 })
      const def = scenarioId ? ruleset.defById.get(scenarioId) : undefined
      ruleset.prefetch([...sessionFiles(ruleset.manifest), ...def ? scenarioFiles(ruleset, def) : []])
      return openScoringSession(ruleset)
    })()
    // a failed load is not cached, so the next message retries it
    session.catch(() => sessions.delete(rulesetId))
    sessions.set(rulesetId, session)
  }
  return session
}

// the generator sha injected at deploy (npm run deploy:scorer, tools/deploy-scorer.mjs); when absent (wrangler dev),
// stored rotations are keyed by the package's generator
declare const LB_GENERATOR_SHA: string | undefined

const runningGenerator = typeof LB_GENERATOR_SHA === 'string' ? LB_GENERATOR_SHA : null

// pending writes of stored rotations; after a failed write, the program is generated again at its next use
const pendingWrites = new Set<Promise<void>>()

// waits for every pending stored-rotation write in this isolate
export async function settleWrites(): Promise<void> {
  while (pendingWrites.size) await Promise.all([...pendingWrites])
}

// stored rotations in R2, gzipped by content key (about 14x smaller); a plain `<key>.json` is read when there is no
// gzipped copy, both in one round trip. the bucket's lifecycle rule expires `rotation-store/` objects
// (OPERATIONS.md), and an expired program is generated again
export function bucketRotations(bucket: R2Bucket): RotationStore {
  return {
    async get(key) {
      const [packed, plain] = await Promise.all([bucket.get(rotationKey(key, { gzipped: true })), bucket.head(rotationKey(key, { gzipped: false }))])
      if (packed) return gunzipText(await packed.arrayBuffer())
      return plain ? (await bucket.get(rotationKey(key, { gzipped: false })))?.text() ?? null : null
    },
    async put(key, text) {
      const write: Promise<void> = (async () => {
        await bucket.put(rotationKey(key, { gzipped: true }), await gzipText(text),
          { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } })
      })().catch((error: unknown) => console.error(`stored rotation not written: ${key}`, error))
        .finally(() => { pendingWrites.delete(write) })
      pendingWrites.add(write)
    },
  }
}

// generator hash to the namespace of its stored programs (program_namespaces, written at a rollout's start:
// leaderboard/features/rulesets/checks.ts programNamespace), read at most once a minute per isolate; empty when it cannot be read
const NAMESPACES_MS = 60_000

let namespaces: { at: number; map: Promise<ReadonlyMap<string, string>> } | null = null

export function programNamespaces(env: Pick<ScorerEnv, 'DB'>): Promise<ReadonlyMap<string, string>> {
  const now = Date.now()
  if (!namespaces || now - namespaces.at > NAMESPACES_MS) {
    const map = env.DB.prepare('SELECT generator, namespace FROM program_namespaces').all<{ generator: string; namespace: string }>()
      .then(({ results }) => new Map(results.map((row) => [row.generator, row.namespace])))
      .catch((error) => { console.error(`program namespaces: ${error instanceof Error ? error.message : String(error)}`); return new Map<string, string>() })
    namespaces = { at: now, map }
  }
  return namespaces.map
}

// a session's scoring context: the offline anchors, and programs through the stored rotations (none with a
// substituted generator)
export async function scoringContext(env: ScorerEnv, session: ScoringSession, services: ScorerServices = {}): Promise<ScenarioScoringContext> {
  const context = session.context(services.execute ?? offlineAnchorExecutor((id) => session.ruleset.anchorsFor(id)))
  if (services.generate) return { ...context, generate: services.generate }
  return { ...context, programs: programShelf(bucketRotations(env.LB_DATA), session.ruleset, runningGenerator, await programNamespaces(env)) }
}
