/*
  Author: Runor Ewhro
  description: ruleset lifecycle routes for staff with rulesets.manage. ruleset files are uploaded through the api,
               then published, then rolled out: each board installs the ruleset as rolling and scores every kept build
               into it on the bulk lane, except the boards the rollout carries over (carry.ts), which take it at
               go-live without a rescore; the ruleset goes live when every board finishes (advanceRollouts, run by the
               hourly upkeep or /admin/sweep). cancelling a rollout drops its scores on every board.
*/

import { HttpError, json, readJsonBody } from '../../lib/http.ts'
import type { ApiEnv } from '../../env.ts'
import {
  contentKey, getRuleset, goLiveStatements, liveRulesetId, rulesetKey, rulesetResonators,
  FINGERPRINT_BODY_BYTES, hexOr, dataFingerprintCount, dataFingerprintsStatement, validScenarioFingerprints,
} from '../../db/rulesets.ts'
import { finishRolloutStatement, getRollout, openRollouts, rolloutLiveStatement, startRolloutStatement, type RolloutKeep } from '../../db/rollouts.ts'
import { auditStatement } from '../../lib/audit.ts'
import { parseBuildId } from '../../lib/ids.ts'
import type { RouteContext } from '../router.ts'
import { authorize, staffAudit as audit, staffName } from '../auth/staff.ts'
import { rolledOut, rulesetJobs, syncBoards } from '../boardCommands.ts'
import { boardOf } from '../stubs.ts'
import { STALL_MS } from '../../board/BoardDO.ts'
import { sweepBoards } from '../maintenance.ts'
import { scenariosWithoutAnchors } from '@lb/scoring'
import { carriedResonators, carrySide } from './carry.ts'
import { checkVerdict, programNamespace, type CheckVerdict } from './checks.ts'
import type { RulesetManifest } from '@lb/contract/ruleset'

// a ruleset file path: what the assembler writes, nothing that climbs out of the ruleset's folder
const FILE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

// PUT /admin/rulesets/:id/files?path=: uploads one file of an unpublished ruleset; the manifest is uploaded last.
// every other file is stored by its own sha256 (contentKey), once for every ruleset that holds it
export async function uploadRulesetFile(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  const { env, params, url } = context
  const path = url.searchParams.get('path') ?? ''
  if (!FILE_PATH.test(path) || path.includes('..')) throw new HttpError('bad_request', 'path names a file inside the ruleset')
  // a published ruleset is immutable: its manifest hash is on record
  if (await getRuleset(env.LB, params.id)) throw new HttpError('duplicate', `ruleset ${params.id} is already published`)
  const body = await context.request.arrayBuffer()
  const sha256 = hex(await crypto.subtle.digest('SHA-256', body))
  await env.LB_DATA.put(path === 'manifest.json' ? rulesetKey(params.id, path) : contentKey(sha256), body,
    { httpMetadata: { contentType: 'application/json' } })
  return json({ path, sha256, bytes: body.byteLength }, { status: 201 })
}

// hashes one request asks about: each is an R2 head, inside a request's subrequest budget
export const MISSING_HASHES_MAX = 500

// POST /admin/ruleset-files/missing { hashes }: the hashes no ruleset has stored yet, which a publish uploads
export async function missingRulesetFiles(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  // a hash is 67 characters of json, with its quotes and comma
  const body = await readJsonBody<{ hashes?: unknown }>(context.request, 67 * (MISSING_HASHES_MAX + 1))
  const hashes = Array.isArray(body.hashes) ? body.hashes : null
  if (!hashes || hashes.length > MISSING_HASHES_MAX || !hashes.every((sha) => typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha))) {
    throw new HttpError('bad_request', `hashes is a list of at most ${MISSING_HASHES_MAX} sha256 hex strings`)
  }
  const stored = await Promise.all(hashes.map((sha) => context.env.LB_DATA.head(contentKey(sha as string))))
  return json({ missing: hashes.filter((_, index) => !stored[index]) })
}

// POST /admin/rulesets/:id/fingerprint { fingerprint, scorer, data, manifestSha256 }: stamps a ruleset after the
// fact. the fingerprint and scorer name the code it was published with and are written once. data fingerprints are
// the folder's units read by this checkout's rules (tools/lib/fingerprint.mjs), which every ruleset must be compared
// by, so they are accepted from any checkout with the published manifest hash and replace the recorded ones
export async function stampFingerprint(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'rulesets.manage')
  const { env, params } = context
  const body = await readJsonBody<{ fingerprint?: string; scorer?: string; data?: unknown; manifestSha256?: string }>(
    context.request, FINGERPRINT_BODY_BYTES)
  const fingerprint = hexOr(body.fingerprint)
  const data = body.data === undefined ? null : validScenarioFingerprints(body.data)
  if (body.data !== undefined && !data) throw new HttpError('bad_request', 'data fingerprints map <resonator>:<team>:<weapon> to 64 hex characters')
  if (!fingerprint && !data) throw new HttpError('bad_request', 'stamp a fingerprint, data fingerprints, or both')
  const ruleset = await getRuleset(env.LB, params.id)
  if (!ruleset) throw new HttpError('not_found', 'no such ruleset')
  if (data && body.manifestSha256 !== ruleset.manifest_sha256) {
    throw new HttpError('bad_request', `data fingerprints come from ${ruleset.id}'s published folder (manifest ${ruleset.manifest_sha256.slice(0, 12)})`)
  }
  await env.LB.batch([
    ...(fingerprint ? [env.LB.prepare('UPDATE rulesets SET fingerprint = COALESCE(fingerprint, ?), scorer = COALESCE(scorer, ?) WHERE id = ?')
      .bind(fingerprint, hexOr(body.scorer), ruleset.id)] : []),
    ...(data ? [dataFingerprintsStatement(env.LB, ruleset.id, data, { replace: true })] : []),
    audit(context, who, { action: 'ruleset.publish', subjectKind: 'ruleset', subjectId: ruleset.id,
      data: { stamped: true, fingerprint: fingerprint && !ruleset.fingerprint ? fingerprint : null, data: data ? Object.keys(data).length : 0 } }),
  ])
  return json({ rulesetId: ruleset.id, fingerprint: ruleset.fingerprint ?? fingerprint, data: await dataFingerprintCount(env.LB, ruleset.id) })
}

// GET /admin/rulesets: every ruleset, newest first, with its rollout
export async function listRulesets(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  const db = context.env.LB
  const { results } = await db.prepare(`SELECT r.id, r.no, r.status, r.engine_ver, r.rotation_ver, r.fingerprint, r.scorer, r.created_at, r.live_at,
      o.status AS rollout_status, o.started_at AS rollout_started_at, o.live_at AS rollout_live_at
    FROM rulesets r LEFT JOIN rollouts o ON o.ruleset_id = r.id ORDER BY r.created_at DESC LIMIT 50`).all()
  return json({ live: await liveRulesetId(db), rulesets: results })
}

export function requireOfflineAnchorFiles(manifest: RulesetManifest): void {
  const missing = scenariosWithoutAnchors(manifest)
  if (missing.length) throw new HttpError('bad_request', `${missing.length} scenarios of ${manifest.id} have no offline anchors (${missing.slice(0, 5).join(', ')}`
    + `${missing.length > 5 ? ', …' : ''}). Generate offline anchors before publishing the ruleset.`)
}

// POST /admin/rulesets/:id/rollout { force, keep }: scores every kept build into a published ruleset
export async function startRollout(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'rulesets.manage')
  const { env, params, now } = context
  const db = env.LB
  const body = await readJsonBody<{ force?: boolean; keep?: boolean }>(context.request)
    .catch(() => ({ force: false, keep: undefined }))
  const ruleset = await getRuleset(db, params.id)
  if (!ruleset || ruleset.status !== 'building') throw new HttpError('not_found', 'no such ruleset waiting to go live')
  const manifest = await (await env.LB_DATA.get(rulesetKey(ruleset.id, 'manifest.json')))?.json<RulesetManifest>()
  if (!manifest) throw new HttpError('bad_request', `The manifest for ${ruleset.id} is missing.`)
  requireOfflineAnchorFiles(manifest)
  if (await getRollout(db, ruleset.id)) throw new HttpError('duplicate', `ruleset ${ruleset.id} was already rolled out`)
  const open = await openRollouts(db)
  if (open.length) throw new HttpError('duplicate', `ruleset ${open[0].ruleset_id} is still rolling out`)
  const from = await liveRulesetId(db)
  const live = from ? await getRuleset(db, from) : null
  // an unchanged scorer and data would score every build the same again
  if (!body.force && live?.fingerprint && live.fingerprint === ruleset.fingerprint) {
    throw new HttpError('bad_request', `${ruleset.id} has the live ruleset's fingerprint: nothing would score differently (force to rescore anyway)`)
  }
  const keep: RolloutKeep = body.keep === false ? 'none' : 'reuse'
  // the same scorer code needs no check; a new one reuses old scores only where its check confirms them (cellsOf)
  const sameCode = !!ruleset.scorer && ruleset.scorer === live?.scorer
  const checked = from && !sameCode ? await checkedScenarios(db, ruleset.id, from, ruleset.scorer) : null
  const boards = (await rulesetResonators(db, ruleset.id)).length
  // boards the new ruleset leaves as they are take it at go-live without a rescore; a forced rollout or one with
  // keep 'none' rescores every board
  const carried = from && keep !== 'none' && !body.force ? await carriedBoards(env, from, ruleset.id, sameCode) : []
  // stored programs remain readable under a new generator whose check found it making the same programs (checks.ts)
  const programs = from && !sameCode ? await programNamespace(env, ruleset.id, from, ruleset.scorer ?? null, now) : null
  await db.batch([
    ...programs?.statements ?? [],
    startRolloutStatement(db, { ruleset_id: ruleset.id, from_ruleset: from, keep, boards, started_by: staffName(who), started_at: now }),
    ...(carried.length ? [db.prepare(`INSERT INTO rollout_carry (ruleset_id, resonator_id) SELECT ?, value FROM json_each(?)`)
      .bind(ruleset.id, JSON.stringify(carried))] : []),
    audit(context, who, { action: 'ruleset.rollout', subjectKind: 'ruleset', subjectId: ruleset.id,
      data: { from, boards, keep, sameCode, checked: checked?.size ?? null, carried: carried.length, programs: programs?.programs ?? null } }),
  ])
  // each board installs the ruleset and fans its builds out from its alarm; a carried board waits for go-live
  await syncBoards(env, ruleset.id)
  return json({ rulesetId: ruleset.id, from, boards, keep, sameCode, checked: checked ? summarize(checked) : null, carried,
    programs: programs?.programs ?? null },
    { status: 202 })
}

// a ruleset's check verdicts against `from` by scenario key (moderation/checks.ts), from its own scorer's samples
// only
async function checkedScenarios(db: D1Database, rulesetId: string, from: string, scorer: string | null | undefined) {
  if (!scorer) return new Map<string, CheckVerdict>()
  const { results } = await db.prepare(`SELECT key, samples, differing, same_program, program_differing FROM ruleset_check_scenarios
    WHERE ruleset_id = ? AND from_ruleset = ? AND scorer = ?`).bind(rulesetId, from, scorer)
    .all<{ key: string; samples: number; differing: number; same_program: number; program_differing: number }>()
  return new Map(results.map((row) => [row.key, checkVerdict(row)]))
}

const summarize = (checked: Map<string, CheckVerdict>) => {
  const counts = { scenarios: checked.size, same: 0, program: 0, differs: 0 }
  for (const verdict of checked.values()) counts[verdict] += 1
  return counts
}

// the boards a rollout from `from` to `to` leaves as they are, or none when either ruleset's files are missing
async function carriedBoards(env: ApiEnv, from: string, to: string, sameCode: boolean): Promise<string[]> {
  const [before, after] = await Promise.all([carrySide(env, from), carrySide(env, to)])
  if (!before || !after) return []
  const scorer = sameCode ? null : (await getRuleset(env.LB, to))?.scorer
  const checked = sameCode ? null : await checkedScenarios(env.LB, to, from, scorer)
  return carriedResonators(before, after, (key) => sameCode || checked?.get(key) === 'same')
}

// POST /admin/rulesets/:id/rollout/cancel: stops rescoring; each board drops the rolling ruleset's tables
export async function cancelRollout(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'rulesets.manage')
  const { env, params, now } = context
  const rollout = await getRollout(env.LB, params.id)
  if (!rollout || rollout.status !== 'scoring') throw new HttpError('not_found', 'no rollout in progress for this ruleset')
  await env.LB.batch([finishRolloutStatement(env.LB, rollout.ruleset_id, 'cancelled', now),
    audit(context, who, { action: 'ruleset.rollout_cancel', subjectKind: 'ruleset', subjectId: rollout.ruleset_id })])
  await syncBoards(env, rollout.ruleset_id)
  return json({ rulesetId: rollout.ruleset_id, cancelled: true })
}

// POST /admin/rulesets/:id/rescore { buildIds, errors }: start these builds over on the ruleset, or those with an
// error (a slice per board and call), or every kept one
export async function rescoreBuilds(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'rulesets.manage')
  const { env, params } = context
  const ruleset = await getRuleset(env.LB, params.id)
  if (!ruleset || ruleset.status === 'archived') throw new HttpError('not_found', 'no such open ruleset')
  const body = await readJsonBody<{ buildIds?: unknown; errors?: unknown }>(context.request)
    .catch(() => ({ buildIds: undefined, errors: undefined }))
  const named = Array.isArray(body.buildIds) ? body.buildIds.filter((id): id is string => typeof id === 'string') : null
  const byBoard = new Map<number, number[] | 'all' | 'errors'>()
  if (named) {
    for (const id of named) {
      const key = parseBuildId(id)
      if (!key) throw new HttpError('bad_request', `${id} is not a build id`)
      const list = byBoard.get(key.resonator)
      byBoard.set(key.resonator, [...(Array.isArray(list) ? list : []), key.local])
    }
  } else {
    for (const id of await rulesetResonators(env.LB, ruleset.id)) byBoard.set(Number(id), body.errors === true ? 'errors' : 'all')
  }
  // named builds run in the interactive lane; the rest is bulk work
  const lane = named ? 'interactive' as const : 'bulk' as const
  const sent = await Promise.all([...byBoard].map(([resonator, locals]) => boardOf(env, resonator).rescore(resonator, ruleset.no, locals, lane)))
  const builds = sent.reduce((a, b) => a + b, 0)
  await audit(context, who, { action: 'ruleset.rescore', subjectKind: 'ruleset', subjectId: ruleset.id, data: { builds, named: !!named, ...(!named && body.errors === true ? { errors: true } : {}) } }).run()
  return json({ rulesetId: ruleset.id, builds }, { status: 202 })
}

// POST /admin/sweep { stallMs }: runs every board's upkeep and the rollout pass immediately
export async function sweepNow(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  const body = await readJsonBody<{ stallMs?: number; standings?: boolean }>(context.request).catch(() => ({ stallMs: undefined, standings: false }))
  const stallMs = typeof body.stallMs === 'number' && body.stallMs >= 0 ? body.stallMs : STALL_MS
  // standings: every board rechecks each player's standing, as at a go-live (a repair for D1's player_boards)
  return json({ scoring: await sweepBoards(context.env, stallMs, { standings: body.standings === true }),
    rollouts: await advanceRollouts(context.env, context.now) })
}

export interface RolloutReport {
  // rulesets made live in this pass
  live: string[]
  // rollouts finished this pass
  done: string[]
}

// makes a rollout live once every board finishes; each board retires the old ruleset on its next catalog sync. while
// any build has an error the old ruleset stays live, because a job given up on finishes like a scored one and a
// scorer that was down would put empty boards live; rescoring those builds releases it, and so does activating it
// with allowFailed
export async function advanceRollouts(env: Pick<ApiEnv, 'LB' | 'BOARDS'>, now: number): Promise<RolloutReport> {
  const db = env.LB
  const report: RolloutReport = { live: [], done: [] }
  for (const rollout of await openRollouts(db)) {
    const jobs = await rulesetJobs(env, rollout.ruleset_id, { force: false })
    if (!rolledOut(jobs)) continue
    const ruleset = await getRuleset(db, rollout.ruleset_id)
    if (ruleset?.status === 'building' && jobs.errored > 0) {
      console.warn('rollout held', JSON.stringify({ ruleset: rollout.ruleset_id, errored: jobs.errored, builds: jobs.builds }))
      continue
    }
    const system = { actorKind: 'system' as const, actorId: null, subjectKind: 'ruleset' as const, subjectId: rollout.ruleset_id }
    if (ruleset?.status === 'building') {
      const previous = await liveRulesetId(db)
      await db.batch([...goLiveStatements(db, rollout.ruleset_id, now), rolloutLiveStatement(db, rollout.ruleset_id, now),
        auditStatement(db, { ...system, action: 'ruleset.activate', data: { previous, rollout: true } }, now)])
      report.live.push(rollout.ruleset_id)
    }
    await finishRolloutStatement(db, rollout.ruleset_id, 'done', now).run()
    await syncBoards(env, rollout.ruleset_id)
    report.done.push(rollout.ruleset_id)
  }
  return report
}

// GET /admin/rulesets/:id/progress: a ruleset's rollout and its boards' jobs
export async function rolloutStatus(env: Pick<ApiEnv, 'LB' | 'BOARDS'>, rulesetId: string) {
  const [rollout, progress] = await Promise.all([getRollout(env.LB, rulesetId), rulesetJobs(env, rulesetId, { force: false })])
  return { rollout, progress }
}
