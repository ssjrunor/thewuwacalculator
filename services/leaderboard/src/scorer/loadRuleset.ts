/*
  Author: Runor Ewhro
  description: loads and caches verified ruleset scoring sessions per Worker isolate.
*/

import { openRuleset, openScoringSession, type RulesetFiles, type ScoringSession } from '@lb/scoring'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { getRuleset, rulesetKey, rulesetObject } from '../db/rulesets.ts'
import type { ScorerEnv } from '../env.ts'

// a ruleset's files as the engine reads them: the manifest first (openRuleset), whose hashes then name every other
// file's content-addressed object
export function bucketFiles(bucket: R2Bucket, rulesetId: string): RulesetFiles {
  let manifestBytes: Uint8Array<ArrayBuffer> | null = null
  let manifest: Promise<Pick<RulesetManifest, 'hashes'> | null> | null = null
  const manifestOf = () => manifest ??= (async () => {
    manifestBytes ??= await bucket.get(rulesetKey(rulesetId, 'manifest.json')).then(async (object) => object ? new Uint8Array(await object.arrayBuffer()) : null)
    return manifestBytes ? JSON.parse(new TextDecoder().decode(manifestBytes)) as RulesetManifest : null
  })()
  return {
    async read(path) {
      if (path === 'manifest.json') {
        const object = await bucket.get(rulesetKey(rulesetId, path))
        return manifestBytes = object ? new Uint8Array(await object.arrayBuffer()) : null
      }
      const object = await rulesetObject(bucket, rulesetId, path, await manifestOf())
      return object ? new Uint8Array(await object.arrayBuffer()) : null
    },
  }
}

// share in-flight verification and initialization between messages for the same ruleset
const sessions = new Map<string, Promise<ScoringSession>>()

export function loadScoringSession(env: ScorerEnv, rulesetId: string): Promise<ScoringSession> {
  let session = sessions.get(rulesetId)
  if (!session) {
    session = (async () => {
      const row = await getRuleset(env.LB, rulesetId)
      if (!row) throw new Error(`ruleset ${rulesetId} is not published`)
      // the published database hash authenticates the manifest before individual file hashes are checked
      const ruleset = await openRuleset(bucketFiles(env.LB_DATA, rulesetId), { expectedManifestSha256: row.manifest_sha256 })
      return openScoringSession(ruleset)
    })()
    // a failed load is not cached; the next message retries it
    session.catch(() => sessions.delete(rulesetId))
    sessions.set(rulesetId, session)
  }
  return session
}
