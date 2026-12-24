/*
  Author: Runor Ewhro
  description: publishes a ruleset uploaded to LB_DATA (rollouts.ts), reads its progress, and activates a fully scored
               one by hand, for staff with lb.rulesets.manage.
*/

import type { RulesetManifest } from '@lb/contract/ruleset'
import { sha256Hex } from '@lb/contract/canonical'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import {
  dataFingerprintsStatement, FINGERPRINT_BODY_BYTES, getRuleset, goLiveStatements, hexOr, liveRulesetId,
  nextRulesetNo, publishStatements, validScenarioFingerprints,
} from '../../db/rulesets.ts'
import { authorize, staffAudit as audit } from '../../../platform/auth/staff.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { requireOfflineAnchorFiles, rolloutStatus } from './rollouts.ts'
import { rulesetKey } from '../../shared/r2.ts'
import { rulesetJobs, syncBoards } from '../upkeep/boards.ts'

async function readObjectJson<T>(bucket: R2Bucket, key: string): Promise<{ value: T; text: string }> {
  const object = await bucket.get(key)
  if (!object) throw new HttpError('not_found', `${key} is not in LB_DATA`)
  const text = await object.text()
  return { value: JSON.parse(text) as T, text }
}

// records a ruleset uploaded to LB_DATA as `building`, with the hash of its uploaded manifest
async function publishRuleset(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params, now } = context
  const body = await readJsonBody(context.request, FINGERPRINT_BODY_BYTES)
  if (await getRuleset(env.DB, params.id)) throw new HttpError('duplicate', `ruleset ${params.id} is already published`)
  const { value: manifest, text } = await readObjectJson<RulesetManifest>(env.LB_DATA, rulesetKey(params.id, 'manifest.json'))
  const sha = await sha256Hex(text)
  if (manifest.id !== params.id || sha !== body.manifestSha256) {
    throw new HttpError('bad_request', `uploaded manifest hashes ${sha}, expected ${body.manifestSha256}`)
  }
  requireOfflineAnchorFiles(manifest)
  // reference values are stored in the R2 package; the catalog stores the scenarios, numbered into each resonator's
  // cells
  const statements = publishStatements(env.DB, manifest, sha, await nextRulesetNo(env.DB), now)
  // d1 batches are transactions, sized under the statement limit
  for (let start = 0; start < statements.length; start += 500) await env.DB.batch(statements.slice(start, start + 500))
  if (typeof body.fingerprint === 'string' && /^[0-9a-f]{64}$/.test(body.fingerprint)) {
    // the hash of the scorer code for the ruleset's checks, and the package's fingerprint
    await env.DB.prepare('UPDATE rulesets SET fingerprint = ?, scorer = ? WHERE id = ?').bind(body.fingerprint, hexOr(body.scorer), params.id).run()
  }
  // data fingerprints identify the scenarios whose data a rollout changed (leaderboard/features/rulesets/checks.ts samples the
  // others)
  const data = validScenarioFingerprints(body.data)
  if (data) await dataFingerprintsStatement(env.DB, params.id, data).run()
  await audit(context, who, { action: 'ruleset.publish', subjectKind: 'ruleset', subjectId: params.id,
    data: { manifestSha256: sha, scenarios: manifest.scenarios.length } }).run()
  return json({ rulesetId: params.id, scenarios: manifest.scenarios.length }, { status: 201 })
}

async function rulesetProgress(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const ruleset = await getRuleset(context.env.DB, context.params.id)
  if (!ruleset) throw new HttpError('not_found', 'no such ruleset')
  const [jobs, { rollout, progress }] = await Promise.all([rulesetJobs(context.env, ruleset.id, { force: false }),
    rolloutStatus(context.env, ruleset.id)])
  return json({ rulesetId: ruleset.id, status: ruleset.status, fingerprint: ruleset.fingerprint ?? null, activeBuilds: jobs.builds,
    jobs, rollout, progress })
}

// activates a fully rescored ruleset and archives the live one
async function activateRuleset(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params, now } = context
  const ruleset = await getRuleset(env.DB, params.id)
  if (!ruleset || ruleset.status !== 'building') throw new HttpError('not_found', 'no such building ruleset')
  const { value: manifest } = await readObjectJson<RulesetManifest>(env.LB_DATA, rulesetKey(ruleset.id, 'manifest.json'))
  requireOfflineAnchorFiles(manifest)
  const jobs = await rulesetJobs(env, ruleset.id)
  const body = await readJsonBody(context.request).catch(() => ({ allowFailed: false }))
  if (jobs.scoring > 0) throw new HttpError('forbidden', `${jobs.scoring} builds are still scoring`)
  // wait until every installed board is settled, because a board lists a rollout's builds after its walk
  if (jobs.installed === jobs.boards && jobs.settled < jobs.boards) {
    throw new HttpError('forbidden', `${jobs.boards - jobs.settled} boards are still walking or writing their entries`)
  }
  if (jobs.failed > 0 && !body.allowFailed) throw new HttpError('forbidden', `${jobs.failed} builds failed to score`)
  if (jobs.errored > 0 && !body.allowFailed) throw new HttpError('forbidden', `${jobs.errored} builds have scenarios that ended in an error`)
  const previous = await liveRulesetId(env.DB)
  await env.DB.batch([...goLiveStatements(env.DB, ruleset.id, now),
    audit(context, who, { action: 'ruleset.activate', subjectKind: 'ruleset', subjectId: ruleset.id, data: { previous } })])
  // each board drops the old ruleset's tables at go-live (BoardDO.syncCatalog)
  await syncBoards(env, ruleset.id)
  return json({ rulesetId: ruleset.id, previous })
}

export const routes: Route[] = [
  ['POST', '/admin/rulesets/:id/publish', publishRuleset],
  ['GET', '/admin/rulesets/:id/progress', rulesetProgress],
  ['POST', '/admin/rulesets/:id/activate', activateRuleset],
]
