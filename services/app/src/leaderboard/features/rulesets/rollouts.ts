/*
  Author: Runor Ewhro
  description: uploads ruleset files and runs rollouts, for staff with lb.rulesets.manage.
*/

// every board installs a rolled-out ruleset as rolling and scores its stored builds on the bulk lane, except the
//   boards carried over (carry.ts); the ruleset goes live when all boards finish
// with the rollout governor bound (governor/), a rollout is a scheduled window it runs from start to cleanup, and the
//   steps here (checkRollout, beginRollout, goLive, endRollout) are its parts. without it, the rollout starts at once
//   and goes live from advanceRollouts (the hourly upkeep or /admin/sweep), which also covers a rollout the governor
//   does not run
// cancelling a rollout deletes its scores on every board

import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import type { ApiEnv } from '../../../env.ts'
import {
  getRuleset, goLiveStatements, liveRulesetId, rulesetResonators, FINGERPRINT_BODY_BYTES, hexOr,
  dataFingerprintCount, dataFingerprintsStatement, validScenarioFingerprints,
} from '../../db/rulesets.ts'
import { finishRolloutStatement, getRollout, openRollouts, rolloutLiveStatement, startRolloutStatement, type RolloutKeep } from '../../db/rollouts.ts'
import { auditStatement } from '../../../platform/db/audit.ts'
import { parseBuildId } from '../../../platform/shared/ids.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { authorize, staffAudit as audit, staffName } from '../../../platform/auth/staff.ts'
import { boardOf } from '../../shared/stubs.ts'
import { STALL_MS } from '../../board/alarm.ts'
import { scenariosWithoutAnchors } from '@lb/scoring'
import { carriedResonators, carrySide } from './carry.ts'
import { checkVerdict, programNamespace, type CheckVerdict, type ProgramsKept } from './checks.ts'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { contentKey, rulesetKey } from '../../shared/r2.ts'
import { sha256Hex } from '../../../platform/shared/hash.ts'
import { rolledOut, rulesetJobs, syncBoards, sweepBoards } from '../upkeep/boards.ts'
import { governorOf } from '../../shared/governor.ts'
import { governedRun } from '../../db/rolloutRuns.ts'

// a ruleset file path as written by the assembler, inside the ruleset's folder
const FILE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/

// PUT /admin/rulesets/:id/files?path=: uploads one file of an unpublished ruleset, the manifest last. other files are
// stored once under their sha256 (contentKey) and shared between rulesets
async function uploadRulesetFile(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const { env, params, url } = context
  const path = url.searchParams.get('path') ?? ''
  if (!FILE_PATH.test(path) || path.includes('..')) throw new HttpError('bad_request', 'path names a file inside the ruleset')
  // a published ruleset is immutable, identified by its recorded manifest hash
  if (await getRuleset(env.DB, params.id)) throw new HttpError('duplicate', `ruleset ${params.id} is already published`)
  const body = await context.request.arrayBuffer()
  const sha256 = await sha256Hex(body)
  await env.LB_DATA.put(path === 'manifest.json' ? rulesetKey(params.id, path) : contentKey(sha256), body,
    { httpMetadata: { contentType: 'application/json' } })
  return json({ path, sha256, bytes: body.byteLength }, { status: 201 })
}

// hashes per request, each an R2 head within a request's subrequest limit
const MISSING_HASHES_MAX = 500

// POST /admin/ruleset-files/missing { hashes }: the hashes not stored for any ruleset, which a publish uploads
async function missingRulesetFiles(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  // a hash is 67 characters of json, with its quotes and comma
  const body = await readJsonBody(context.request, 67 * (MISSING_HASHES_MAX + 1))
  const hashes = Array.isArray(body.hashes) ? body.hashes : null
  if (!hashes || hashes.length > MISSING_HASHES_MAX || !hashes.every((sha) => typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha))) {
    throw new HttpError('bad_request', `hashes is a list of at most ${MISSING_HASHES_MAX} sha256 hex strings`)
  }
  const stored = await Promise.all(hashes.map((sha) => context.env.LB_DATA.head(contentKey(sha as string))))
  return json({ missing: hashes.filter((_, index) => !stored[index]) })
}

// POST /admin/rulesets/:id/fingerprint { fingerprint, scorer, data, manifestSha256 }: records a published ruleset's
// fingerprint and scorer once, and replaces its data fingerprints, the hashes of its units under this checkout's
// rules (tools/lib/fingerprint.mjs), so all rulesets are compared by the same rules. the manifest hash must match the
// published one
async function stampFingerprint(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params } = context
  const body = await readJsonBody(context.request, FINGERPRINT_BODY_BYTES)
  const fingerprint = hexOr(body.fingerprint)
  const data = body.data === undefined ? null : validScenarioFingerprints(body.data)
  if (body.data !== undefined && !data) throw new HttpError('bad_request', 'data fingerprints map <resonator>:<team>:<weapon> to 64 hex characters')
  if (!fingerprint && !data) throw new HttpError('bad_request', 'stamp a fingerprint, data fingerprints, or both')
  const ruleset = await getRuleset(env.DB, params.id)
  if (!ruleset) throw new HttpError('not_found', 'no such ruleset')
  if (data && body.manifestSha256 !== ruleset.manifest_sha256) {
    throw new HttpError('bad_request', `data fingerprints come from ${ruleset.id}'s published folder (manifest ${ruleset.manifest_sha256.slice(0, 12)})`)
  }
  await env.DB.batch([
    ...(fingerprint ? [env.DB.prepare('UPDATE rulesets SET fingerprint = COALESCE(fingerprint, ?), scorer = COALESCE(scorer, ?) WHERE id = ?')
      .bind(fingerprint, hexOr(body.scorer), ruleset.id)] : []),
    ...(data ? [dataFingerprintsStatement(env.DB, ruleset.id, data, { replace: true })] : []),
    audit(context, who, { action: 'ruleset.publish', subjectKind: 'ruleset', subjectId: ruleset.id,
      data: { stamped: true, fingerprint: fingerprint && !ruleset.fingerprint ? fingerprint : null, data: data ? Object.keys(data).length : 0 } }),
  ])
  return json({ rulesetId: ruleset.id, fingerprint: ruleset.fingerprint ?? fingerprint, data: await dataFingerprintCount(env.DB, ruleset.id) })
}

// GET /admin/rulesets: every ruleset, newest first, with its rollout
async function listRulesets(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const db = context.env.DB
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

interface RolloutOptions {
  // rescore even with the live ruleset's fingerprint, and carry no board
  force: boolean
  // false scores every build again (keep 'none')
  keep: boolean
}

// a rollout's start: what it reuses and carries
export interface BeginResult {
  rulesetId: string
  from: string | null
  boards: number
  keep: RolloutKeep
  sameCode: boolean
  checked: ReturnType<typeof summarize> | null
  carried: string[]
  programs: ProgramsKept | null
}

// an audit statement for a rollout step, by staff or by the governor
type RolloutAudit = (action: 'ruleset.rollout' | 'ruleset.rollout_cancel' | 'ruleset.activate', data?: Record<string, unknown>) => D1PreparedStatement

// what a rollout of `rulesetId` needs: a published ruleset waiting to go live, its manifest with offline anchors, no
// rollout before or in progress, and a different fingerprint from the live ruleset's unless forced
async function checkRollout(env: ApiEnv, rulesetId: string, force: boolean) {
  const db = env.DB
  const ruleset = await getRuleset(db, rulesetId)
  if (!ruleset || ruleset.status !== 'building') throw new HttpError('not_found', 'no such ruleset waiting to go live')
  const manifest = await (await env.LB_DATA.get(rulesetKey(ruleset.id, 'manifest.json')))?.json<RulesetManifest>()
  if (!manifest) throw new HttpError('bad_request', `The manifest for ${ruleset.id} is missing.`)
  requireOfflineAnchorFiles(manifest)
  if (await getRollout(db, ruleset.id)) throw new HttpError('duplicate', `ruleset ${ruleset.id} was already rolled out`)
  const open = await openRollouts(db)
  if (open.length) throw new HttpError('duplicate', `ruleset ${open[0].ruleset_id} is still rolling out`)
  const from = await liveRulesetId(db)
  const live = from ? await getRuleset(db, from) : null
  // refuse a rollout with an unchanged scorer and data, whose scores are all equal
  if (!force && live?.fingerprint && live.fingerprint === ruleset.fingerprint) {
    throw new HttpError('bad_request', `${ruleset.id} has the live ruleset's fingerprint: nothing would score differently (force to rescore anyway)`)
  }
  return { ruleset, from, live }
}

// starts a rollout: records it, with its carried boards and program namespace, and syncs every board, which installs
// the ruleset and queues its builds from its alarm
export async function beginRollout(env: ApiEnv, rulesetId: string, options: RolloutOptions, audit: RolloutAudit, startedBy: string,
  now: number): Promise<BeginResult> {
  const db = env.DB
  const { ruleset, from, live } = await checkRollout(env, rulesetId, options.force)
  const body = options
  const keep: RolloutKeep = body.keep === false ? 'none' : 'reuse'
  // the same scorer code needs no check; a new one reuses old scores where its check confirms them (cellsOf)
  const sameCode = !!ruleset.scorer && ruleset.scorer === live?.scorer
  const checked = from && !sameCode ? await checkedScenarios(db, ruleset.id, from, ruleset.scorer) : null
  const boards = (await rulesetResonators(db, ruleset.id)).length
  // unchanged boards are carried over without a rescore, unless the rollout is forced or has keep 'none'
  const carried = from && keep !== 'none' && !body.force ? await carriedBoards(env, from, ruleset.id, sameCode) : []
  // stored programs stay readable under a new generator when its check produced the same programs (checks.ts)
  const programs = from && !sameCode ? await programNamespace(env, ruleset.id, from, ruleset.scorer ?? null, now) : null
  await db.batch([
    ...programs?.statements ?? [],
    startRolloutStatement(db, { ruleset_id: ruleset.id, from_ruleset: from, keep, boards, started_by: startedBy, started_at: now }),
    ...(carried.length ? [db.prepare(`INSERT INTO rollout_carry (ruleset_id, resonator_id) SELECT ?, value FROM json_each(?)`)
      .bind(ruleset.id, JSON.stringify(carried))] : []),
    audit('ruleset.rollout', { from, boards, keep, sameCode, checked: checked?.size ?? null, carried: carried.length, programs: programs?.programs ?? null }),
  ])
  // each board installs the ruleset and queues its builds from its alarm; a carried board waits for go-live
  await syncBoards(env, ruleset.id)
  return { rulesetId: ruleset.id, from, boards, keep, sameCode, checked: checked ? summarize(checked) : null, carried,
    programs: programs?.programs ?? null }
}

// what a rollout of `rulesetId` would score: each board's stored builds, the boards it would carry over (none with
// `force` or keep false), and the builds left to score
export async function planRollout(env: ApiEnv, rulesetId: string, options: RolloutOptions) {
  const { ruleset, from, live } = await checkRollout(env, rulesetId, options.force)
  const sameCode = !!ruleset.scorer && ruleset.scorer === live?.scorer
  const carried = from && options.keep && !options.force ? await carriedBoards(env, from, ruleset.id, sameCode) : []
  const resonators = await rulesetResonators(env.DB, ruleset.id)
  const jobs = from ? await Promise.all(resonators.map((resonator) => boardOf(env, resonator).jobs(Number(resonator), from, { force: false }))) : []
  const boards = resonators.map((resonator, index) => ({ resonator, builds: jobs[index]?.builds ?? 0, carried: carried.includes(resonator) }))
  return { rulesetId: ruleset.id, from, sameCode, carried, boards,
    builds: boards.reduce((sum, board) => sum + board.builds, 0),
    toScore: boards.reduce((sum, board) => sum + (board.carried ? 0 : board.builds), 0) }
}

// a staff action's audit statement for a rollout step
const staffRolloutAudit = (context: RouteContext, who: Awaited<ReturnType<typeof authorize>>, rulesetId: string): RolloutAudit =>
  (action, data) => audit(context, who, { action, subjectKind: 'ruleset', subjectId: rulesetId, ...(data ? { data } : {}) })

// the governor's audit statement for a rollout step
export const systemRolloutAudit = (db: D1Database, rulesetId: string, now: number): RolloutAudit =>
  (action, data) => auditStatement(db, { actorKind: 'system', actorId: null, action, subjectKind: 'ruleset', subjectId: rulesetId, ...(data ? { data } : {}) }, now)

// POST /admin/rulesets/:id/rollout { force, keep, at, window, background, quiet }: scores every stored build into a
// published ruleset. with the governor, it schedules a window at `at` (now when unset) lasting `window` ms (from the
// estimate when unset), or a rollout beside open boards with `background`
async function startRollout(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params, now } = context
  const body = await readJsonBody(context.request)
    .catch(() => ({ force: false, keep: undefined, at: undefined, window: undefined, background: false }))
  const options: RolloutOptions = { force: body.force === true, keep: body.keep !== false }
  const governor = governorOf(env)
  if (governor) {
    await checkRollout(env, params.id, options.force)
    const at = typeof body.at === 'number' && Number.isFinite(body.at) ? Math.trunc(body.at) : null
    const windowMs = typeof body.window === 'number' && Number.isFinite(body.window) && body.window > 0 ? Math.trunc(body.window) : null
    if (at != null && (at < now - 60_000 || at > now + 30 * 86_400_000)) throw new HttpError('bad_request', 'a rollout starts within the next 30 days')
    const view = await governor.schedule({ rulesetId: params.id, ...options, at, windowMs, background: body.background === true,
      startedBy: staffName(who) })
    return json(view, { status: 202 })
  }
  return json(await beginRollout(env, params.id, options, staffRolloutAudit(context, who, params.id), staffName(who), now), { status: 202 })
}

// a ruleset's check verdicts against `from` by scenario key (leaderboard/features/rulesets/checks.ts), from its own scorer's
// samples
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

// the boards unchanged by a rollout from `from` to `to`, or none when either ruleset's files are missing
async function carriedBoards(env: ApiEnv, from: string, to: string, sameCode: boolean): Promise<string[]> {
  const [before, after] = await Promise.all([carrySide(env, from), carrySide(env, to)])
  if (!before || !after) return []
  const scorer = sameCode ? null : (await getRuleset(env.DB, to))?.scorer
  const checked = sameCode ? null : await checkedScenarios(env.DB, to, from, scorer)
  return carriedResonators(before, after, (key) => sameCode || checked?.get(key) === 'same')
}

// stops a rollout in progress: each board drops the rolling ruleset's tables, and the live ruleset stays
export async function endRollout(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, audit: RolloutAudit, now: number): Promise<void> {
  const rollout = await getRollout(env.DB, rulesetId)
  if (!rollout || rollout.status !== 'scoring') throw new HttpError('not_found', 'no rollout in progress for this ruleset')
  await env.DB.batch([finishRolloutStatement(env.DB, rollout.ruleset_id, 'cancelled', now), audit('ruleset.rollout_cancel')])
  await syncBoards(env, rollout.ruleset_id)
}

// POST /admin/rulesets/:id/rollout/cancel: stops rescoring, and each board drops the rolling ruleset's tables; the
// governor also ends a window it runs for it
async function cancelRollout(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params, now } = context
  const governor = governorOf(env)
  if (governor && (await governor.view())?.run?.rulesetId === params.id) {
    return json({ rulesetId: params.id, cancelled: true, run: await governor.control(params.id, 'abort') })
  }
  await endRollout(env, params.id, staffRolloutAudit(context, who, params.id), now)
  return json({ rulesetId: params.id, cancelled: true })
}

// POST /admin/rulesets/:id/rescore { buildIds, errors }: restarts the named builds on the ruleset, those with an
// error (a slice per board and call), or every stored one
async function rescoreBuilds(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.rulesets.manage')
  const { env, params } = context
  const ruleset = await getRuleset(env.DB, params.id)
  if (!ruleset || ruleset.status === 'archived') throw new HttpError('not_found', 'no such open ruleset')
  const body = await readJsonBody(context.request)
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
    for (const id of await rulesetResonators(env.DB, ruleset.id)) byBoard.set(Number(id), body.errors === true ? 'errors' : 'all')
  }
  // named builds run in the interactive lane, and all others in the bulk lane
  const lane = named ? 'interactive' as const : 'bulk' as const
  const sent = await Promise.all([...byBoard].map(([resonator, locals]) => boardOf(env, resonator).rescore(resonator, ruleset.no, locals, lane)))
  const builds = sent.reduce((a, b) => a + b, 0)
  await audit(context, who, { action: 'ruleset.rescore', subjectKind: 'ruleset', subjectId: ruleset.id, data: { builds, named: !!named, ...(!named && body.errors === true ? { errors: true } : {}) } }).run()
  return json({ rulesetId: ruleset.id, builds }, { status: 202 })
}

// POST /admin/sweep { stallMs, resend }: runs every board's upkeep and the rollout pass immediately
async function sweepNow(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.rulesets.manage')
  const body = await readJsonBody(context.request).catch(() => ({ stallMs: undefined, resend: false }))
  const stallMs = typeof body.stallMs === 'number' && body.stallMs >= 0 ? body.stallMs : STALL_MS
  // resend: every board sends D1 all of its rows again, after D1 was restored to an earlier time
  return json({ scoring: await sweepBoards(context.env, stallMs, { resend: body.resend === true }),
    rollouts: await advanceRollouts(context.env, context.now) })
}

export interface RolloutReport {
  // rulesets activated in this pass
  live: string[]
  // rollouts finished in this pass
  done: string[]
}

// activates a rollout once every board finishes, and each board retires the old ruleset at its next catalog sync. the
// old ruleset stays live while any build has an error, because failed jobs count as finished and a stopped scorer
// leaves the new boards empty; rescoring those builds or activating with allowFailed completes it
// a rollout the governor runs goes live from the governor, which runs the same step (goLive) as soon as it finishes
export async function advanceRollouts(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, now: number): Promise<RolloutReport> {
  const db = env.DB
  const report: RolloutReport = { live: [], done: [] }
  for (const rollout of await openRollouts(db)) {
    if (await governedRun(db, rollout.ruleset_id)) continue
    const jobs = await rulesetJobs(env, rollout.ruleset_id, { force: false })
    if (!rolledOut(jobs)) continue
    const ruleset = await getRuleset(db, rollout.ruleset_id)
    if (ruleset?.status === 'building' && jobs.errored > 0) {
      console.warn('rollout held', JSON.stringify({ ruleset: rollout.ruleset_id, errored: jobs.errored, builds: jobs.builds }))
      continue
    }
    if (await goLive(env, rollout.ruleset_id, now)) report.live.push(rollout.ruleset_id)
    report.done.push(rollout.ruleset_id)
  }
  return report
}

// makes a finished rollout's ruleset live, ends the rollout and syncs its boards, which retire the old ruleset at
// their next catalog sync. returns whether it went live (false when it already was)
export async function goLive(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, now: number): Promise<boolean> {
  const db = env.DB
  const ruleset = await getRuleset(db, rulesetId)
  let live = false
  if (ruleset?.status === 'building') {
    const previous = await liveRulesetId(db)
    await db.batch([...goLiveStatements(db, rulesetId, now), rolloutLiveStatement(db, rulesetId, now),
      systemRolloutAudit(db, rulesetId, now)('ruleset.activate', { previous, rollout: true })])
    live = true
  }
  await finishRolloutStatement(db, rulesetId, 'done', now).run()
  await syncBoards(env, rulesetId)
  return live
}

// GET /admin/rulesets/:id/progress: a ruleset's rollout and its boards' jobs
export async function rolloutStatus(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string) {
  const [rollout, progress] = await Promise.all([getRollout(env.DB, rulesetId), rulesetJobs(env, rulesetId, { force: false })])
  return { rollout, progress }
}

export const routes: Route[] = [
  ['GET', '/admin/rulesets', listRulesets],
  ['PUT', '/admin/rulesets/:id/files', uploadRulesetFile],
  ['POST', '/admin/ruleset-files/missing', missingRulesetFiles],
  ['POST', '/admin/rulesets/:id/rollout', startRollout],
  ['POST', '/admin/rulesets/:id/fingerprint', stampFingerprint],
  ['POST', '/admin/rulesets/:id/rollout/cancel', cancelRollout],
  ['POST', '/admin/rulesets/:id/rescore', rescoreBuilds],
  ['POST', '/admin/sweep', sweepNow],
]
