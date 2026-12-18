/*
  Author: Runor Ewhro
  description: a new scorer's check (lb verify): rescores a sample of stored live scores with the new scorer and
               records, per scenario with unchanged data, whether they match.
*/

// the sample (store.sampleScores) covers every sequence, main echo and set count on the board, without gear whose
//   data changed. it is first drawn over the board's scenarios together, and drawn again per scenario on a board with
//   any difference
// the operator's tool posts results one board at a time, and each part is compared with the board's numbers and the
//   build's R2 detail object
// verdicts (checkVerdict), read by BoardDO.cellsOf: `same`, every sample alike, reuses every score with unchanged
//   reads; `program`, every sample with an unchanged program alike, reuses the scores with an unchanged program;
//   `differs`, anything else or no samples, scores again

import type { ScenarioScore } from '@lb/scoring'
import { HttpError, json, readJsonBody, clampedInt } from '../../http/envelope.ts'
import { getRuleset, liveRulesetId } from '../../db/rulesets.ts'
import { formatBuildId, parseBuildId } from '../../shared/ids.ts'
import { SCORE_FLAGS, toQ } from '../../shared/score.ts'
import { unpackSnapshot } from '../../shared/snapshotPack.ts'
import { boardOf } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { authorize, staffAudit as audit, staffName } from '../../auth/staff.ts'
import { carrySide } from './carry.ts'
import type { ApiEnv } from '../../env.ts'
import { fromBase64, gunzipJson, toBase64 } from '../../shared/codec.ts'
import type { CellDetail, DetailObject } from '../../shared/detail.ts'
import { detailKey } from '../../shared/r2.ts'
import type { SampleCover } from '../../board/sample.ts'
import { cellResult } from '../../scorer/result.ts'

// the parts of a stored score a check compares: its numbers on the board, then its detail
const CHECKED_FIELDS = ['status', 'score', 'damage', 'flags', 'reason', 'stats', 'contribution', 'input', 'anchors', 'program'] as const
type Field = typeof CHECKED_FIELDS[number]

// samples per scenario: the default minimum (where the board has them), the default maximum, and the largest maximum
// a draw can request, regardless of uncovered gear
const PER_SCENARIO = 2
const COVER_SCENARIO = 12
const MAX_PER_SCENARIO = 24
// results per post (the tool posts one board at a time, split to fit)
const MAX_RESULTS = 400
// byte limit of a check body; each result has its stats, contribution, input and anchors
const CHECK_BODY_BYTES = 8_000_000

// a stored score as read by a check
export interface StoredScore {
  status: string
  score: number | null
  damage: number | null
  flags: number
  reason: string | null
  // base64 of the packed stats
  stats: string | null
  detail: Pick<CellDetail, 'contribution' | 'input' | 'anchors' | 'program' | 'programV'> | null
}

// a scenario's verdict from its check's counts
export type CheckVerdict = 'same' | 'program' | 'differs'
export function checkVerdict(row: { samples: number; differing: number; same_program: number; program_differing: number }): CheckVerdict {
  if (row.samples > 0 && row.differing === 0) return 'same'
  if (row.same_program > 0 && row.program_differing === 0) return 'program'
  return 'differs'
}

async function checkTarget(context: RouteContext) {
  const ruleset = await getRuleset(context.env.LB, context.params.id)
  if (!ruleset || ruleset.status !== 'building') throw new HttpError('not_found', 'no such ruleset waiting to go live')
  if (!ruleset.scorer) throw new HttpError('bad_request', `${ruleset.id} was published without its scorer hash; publish it again with this tool`)
  const from = context.url.searchParams.get('from') ?? await liveRulesetId(context.env.LB)
  if (!from || from === ruleset.id) throw new HttpError('bad_request', 'no live ruleset to check against')
  return { ruleset, from }
}

// scenario keys by resonator with the same data fingerprint on both rulesets, which a data reuse applies to
async function samePairs(db: D1Database, to: string, from: string): Promise<Map<string, string[]>> {
  const { results } = await db.prepare(`SELECT n.resonator_id, substr(n.id, length(?1) + 2) AS key FROM scenarios n
      JOIN scenarios o ON o.ruleset_id = ?2 AND o.id = ?2 || substr(n.id, length(?1) + 1)
    WHERE n.ruleset_id = ?1 AND n.data_fingerprint IS NOT NULL AND n.data_fingerprint = o.data_fingerprint`)
    .bind(to, from).all<{ resonator_id: string; key: string }>()
  const pairs = new Map<string, string[]>()
  for (const row of results) pairs.set(row.resonator_id, [...pairs.get(row.resonator_id) ?? [], row.key])
  return pairs
}

// the echoes and sets whose units differ between two rulesets; builds wearing them are excluded from samples
async function movedGear(env: RouteContext['env'], from: string, to: string) {
  const [before, after] = await Promise.all([carrySide(env, from), carrySide(env, to)])
  const echoes = new Set<string>(), sets = new Set<number>()
  if (!before?.units || !after?.units) return null
  for (const unit of new Set([...Object.keys(before.units), ...Object.keys(after.units)])) {
    if (before.units[unit] === after.units[unit]) continue
    if (unit.startsWith('echo:')) echoes.add(unit.slice(5))
    else if (unit.startsWith('set:')) sets.add(Number(unit.slice(4)))
  }
  return { echoes: [...echoes], sets: [...sets] }
}

// GET /admin/rulesets/:id/samples?per=&max=&cover=&from=&resonator=: stored scores of `from` (the live ruleset) on
// each scenario with unchanged data, at least `per` and at most `max` each, with the build snapshot and the new
// scenario id. `cover` selects coverage of the board's gear over its scenarios together ('board', the default) or per
// scenario ('scenario'); `resonator` limits the draw to one board. nothing is drawn without units on both rulesets,
// which show the changed gear
async function checkSamples(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  const { env, url } = context
  const { ruleset, from } = await checkTarget(context)
  const per = clampedInt(url.searchParams, 'per', PER_SCENARIO, MAX_PER_SCENARIO)
  const max = Math.max(per, clampedInt(url.searchParams, 'max', COVER_SCENARIO, MAX_PER_SCENARIO))
  const cover: SampleCover = url.searchParams.get('cover') === 'scenario' ? 'scenario' : 'board'
  const only = url.searchParams.get('resonator')
  const gear = await movedGear(env, from, ruleset.id)
  const pairs = gear ? [...await samePairs(env.LB, ruleset.id, from)].filter(([resonator]) => only == null || resonator === only) : []
  const draw = { per, max, cover, avoidEchoes: gear?.echoes ?? [], avoidSets: gear?.sets ?? [] }
  const drawn = await Promise.all(pairs.map(async ([resonator, keys]) =>
    ({ resonator, keys, ...await boardOf(env, Number(resonator)).samples(Number(resonator), from, keys, draw) })))
  const samples = drawn.flatMap((board) => board.rows.map((row) => ({
    buildId: formatBuildId({ resonator: Number(board.resonator), local: row.local }), scenarioId: `${ruleset.id}:${row.key}`,
    fromScenarioId: `${from}:${row.key}`, snapshot: unpackSnapshot(fromBase64(row.snap)) })))
  return json({ rulesetId: ruleset.id, from, scorer: ruleset.scorer, manifestSha256: ruleset.manifest_sha256, per, max, cover,
    scenarios: drawn.reduce((sum, board) => sum + board.keys.length, 0), eligible: drawn.reduce((sum, board) => sum + board.eligible, 0),
    movedGear: gear ? gear.echoes.length + gear.sets.length : null, samples })
}

// whether a stored score's program hash can be compared with a fresh one's: false when the two were hashed
// differently, and such a score is compared by its other parts and does not count as an unchanged program
const programsCompare = (stored: StoredScore['detail'], fresh: StoredScore['detail']): boolean =>
  !stored?.program || !fresh?.program || (stored.programV ?? 1) === (fresh.programV ?? 1)

// returns the checked parts of a fresh score that differ from the stored one. the ruleset id in a scenario id prefix
// ('<ruleset>:...') is mapped to the stored ruleset's, and other matches of the text are unchanged. the input's
// scenario is compared by its key, because a reused score names its source ruleset. `sameProgram` is true only when
// the hashes match
export function compareScores(stored: StoredScore, score: ScenarioScore, key: string, to: string, from: string): { fields: Field[]; sameProgram: boolean } {
  const fresh = cellResult({ local: 0, gen: 0, rs: 0, cell: 0, key }, score)
  const detail = JSON.parse(fresh.detail ?? 'null') as CellDetail | null
  const prefix = new RegExp(`(?<![\\w.-])${to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'g')
  const text = (value: unknown) => JSON.stringify(value ?? null).replace(prefix, `${from}:`)
  // contribution.team is compared only when the stored score has one
  const contribution = detail?.contribution && !stored.detail?.contribution?.team
    ? { ...detail.contribution, team: undefined } : detail?.contribution
  // the breakdown and peaks are compared only when both scores have them; a lean score has neither
  const lean = ((fresh.flags | stored.flags) & SCORE_FLAGS.lean) !== 0
  const shown = (value: unknown) => lean ? null : value
  const input = (value: CellDetail['input'] | undefined) => value && {
    ...value,
    ...(value.scenarioId?.endsWith(`:${key}`) ? { scenarioId: key } : {}),
    ...(lean && value.members ? { members: value.members.map((member) => ({ ...member, controls: undefined })) } : {}),
  }
  const now: Record<Field, unknown> = {
    status: fresh.status, score: fresh.score == null ? null : toQ(fresh.score), damage: fresh.damage, flags: fresh.flags & ~SCORE_FLAGS.lean, reason: fresh.reason,
    stats: fresh.stats ? toBase64(fresh.stats) : null,
    contribution: text(shown(contribution)), input: text(input(detail?.input)), anchors: text(detail?.anchors), program: detail?.program ?? null,
  }
  const then: Record<Field, unknown> = {
    status: stored.status, score: stored.score == null ? null : toQ(stored.score), damage: stored.damage, flags: stored.flags & ~SCORE_FLAGS.lean,
    reason: stored.reason, stats: stored.stats,
    contribution: text(shown(stored.detail?.contribution)), input: text(input(stored.detail?.input)), anchors: text(stored.detail?.anchors),
    program: stored.detail?.program ?? null,
  }
  const comparable = programsCompare(stored.detail, detail)
  const fields = CHECKED_FIELDS.filter((field) => now[field] !== then[field] && (field !== 'program' || comparable))
  return { fields, sameProgram: comparable && !fields.includes('program') }
}

// the namespace under which a rollout from `from` to `to` reuses stored programs (program_namespaces): the replaced
// generator's, for the same generator or a new one whose check found every sampled program unchanged; else none, and
// the new generator stores its own
export type ProgramsKept = 'same generator' | 'kept' | 'new' | 'unknown'
export async function programNamespace(env: Pick<ApiEnv, 'LB' | 'LB_DATA'>, to: string, from: string, scorer: string | null,
  now: number): Promise<{ programs: ProgramsKept; statements: D1PreparedStatement[] }> {
  const [before, after] = await Promise.all([carrySide(env, from), carrySide(env, to)])
  const [old, next] = [before?.generator ?? null, after?.generator ?? null]
  if (!old || !next) return { programs: 'unknown', statements: [] }
  if (old === next) return { programs: 'same generator', statements: [] }
  const db = env.LB
  const totals = scorer ? await db.prepare(`SELECT COALESCE(SUM(samples), 0) AS samples, COALESCE(SUM(same_program), 0) AS same
    FROM ruleset_check_scenarios WHERE ruleset_id = ? AND from_ruleset = ? AND scorer = ?`).bind(to, from, scorer)
    .first<{ samples: number; same: number }>() : null
  if (!totals?.samples || totals.same !== totals.samples) {
    return { programs: 'new', statements: [db.prepare(`DELETE FROM program_namespaces WHERE generator = ?`).bind(next)] }
  }
  const namespace = (await db.prepare(`SELECT namespace FROM program_namespaces WHERE generator = ?`).bind(old).first<{ namespace: string }>())
    ?.namespace ?? old
  // a generator restored to its own namespace keys under its own hash
  if (namespace === next) return { programs: 'kept', statements: [db.prepare(`DELETE FROM program_namespaces WHERE generator = ?`).bind(next)] }
  return { programs: 'kept', statements: [db.prepare(`INSERT INTO program_namespaces (generator, namespace, ruleset_id, at) VALUES (?, ?, ?, ?)
    ON CONFLICT (generator) DO UPDATE SET namespace = excluded.namespace, ruleset_id = excluded.ruleset_id, at = excluded.at`)
    .bind(next, namespace, to, now)] }
}

// POST /admin/rulesets/:id/verify { from, scorer, record, results: [{ buildId, scenarioId, result }] }: compares a
// sample's results (checkSamples) with the scores stored on `from`, and records the check unless `record` is false.
// accepts only the ruleset's own scorer, on scenarios with unchanged data
export async function recordCheck(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'rulesets.manage')
  const body = await readJsonBody<{ from?: string; scorer?: string; record?: boolean; results?: Array<{ buildId?: string; scenarioId?: string; result?: ScenarioScore }> }>(
    context.request, CHECK_BODY_BYTES)
  if (body.from) context.url.searchParams.set('from', body.from)
  const { env } = context
  const { ruleset, from } = await checkTarget(context)
  if (body.scorer !== ruleset.scorer) {
    throw new HttpError('bad_request', `${ruleset.id} was published with scorer ${ruleset.scorer!.slice(0, 12)}; these scores came from ${String(body.scorer).slice(0, 12)}`)
  }
  const results = Array.isArray(body.results) ? body.results : []
  if (!results.length || results.length > MAX_RESULTS) throw new HttpError('bad_request', `results holds 1 to ${MAX_RESULTS} scores`)
  const pairs = await samePairs(env.LB, ruleset.id, from)
  const differing: Array<{ buildId: string; scenarioId: string; fields: string[] }> = []
  const details = new Map<string, Promise<DetailObject | null>>()
  // a build reused whole by a rollout reads an earlier ruleset's object, named by storedCell
  const detailOf = (detailId: string, resonator: number, buildId: string) => {
    const key = detailKey(detailId, resonator, buildId)
    let found = details.get(key)
    if (!found) {
      found = env.LB_DATA.get(key).then(async (object) => object ? gunzipJson<DetailObject>(await object.arrayBuffer()) : null)
      details.set(key, found)
    }
    return found
  }
  // a check's weight is its sample count; duplicate samples count once
  const seen = new Set<string>()
  const scenarios = new Map<string, { samples: number; differing: number; same_program: number; program_differing: number }>()
  for (const entry of results) {
    if (typeof entry.buildId !== 'string' || typeof entry.scenarioId !== 'string' || !entry.result || entry.result.scenarioId !== entry.scenarioId) {
      throw new HttpError('bad_request', 'each result names its build, its scenario, and the score for that scenario')
    }
    const pair = `${entry.buildId}\n${entry.scenarioId}`
    if (seen.has(pair)) throw new HttpError('bad_request', `${entry.buildId} on ${entry.scenarioId} is listed twice`)
    seen.add(pair)
    const id = parseBuildId(entry.buildId)
    const key = entry.scenarioId.startsWith(`${ruleset.id}:`) ? entry.scenarioId.slice(ruleset.id.length + 1) : null
    const notSample = () => new HttpError('bad_request', `${entry.buildId} on ${entry.scenarioId} is not a sample of ${from}`)
    if (!id || !key || !pairs.get(String(id.resonator))?.includes(key)) throw notSample()
    const numbers = await boardOf(env, id.resonator).storedCell(id.resonator, from, id.local, key)
    if (!numbers) throw notSample()
    const { detailId, ...stored } = numbers
    const detail = (await detailOf(detailId, id.resonator, entry.buildId))?.cells[key] ?? null
    const { fields, sameProgram } = compareScores({ ...stored, detail }, entry.result, key, ruleset.id, from)
    if (fields.length) differing.push({ buildId: entry.buildId, scenarioId: entry.scenarioId, fields })
    const tally = scenarios.get(key) ?? { samples: 0, differing: 0, same_program: 0, program_differing: 0 }
    tally.samples += 1
    if (fields.length) tally.differing += 1
    // a sample with an unchanged program under the new generator measures evaluation alone
    if (sameProgram) {
      tally.same_program += 1
      if (fields.length) tally.program_differing += 1
    }
    scenarios.set(key, tally)
  }
  const counts = { checked: scenarios.size, same: 0, program: 0, differs: 0 }
  for (const tally of scenarios.values()) counts[checkVerdict(tally)] += 1
  const compared = { rulesetId: ruleset.id, from, samples: results.length, differing, scenarios: counts }
  if (body.record === false) return json(compared)
  const db = env.LB
  // a post replaces the verdicts of the board it checked, and the totals are summed from the verdicts
  const verdicts = [...scenarios].map(([key, tally]) => db.prepare(`INSERT INTO ruleset_check_scenarios (ruleset_id, from_ruleset, key, scorer,
      samples, differing, same_program, program_differing, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ruleset_id, from_ruleset, key)
      DO UPDATE SET scorer = excluded.scorer, samples = excluded.samples, differing = excluded.differing, same_program = excluded.same_program,
        program_differing = excluded.program_differing, checked_at = excluded.checked_at`)
    .bind(ruleset.id, from, key, ruleset.scorer, tally.samples, tally.differing, tally.same_program, tally.program_differing, context.now))
  await db.batch([
    ...verdicts,
    db.prepare(`INSERT INTO ruleset_checks (ruleset_id, from_ruleset, scorer, samples, differing, checked_by, checked_at)
      SELECT ?1, ?2, ?3, COALESCE(SUM(samples), 0), COALESCE(SUM(differing), 0), ?4, ?5 FROM ruleset_check_scenarios
      WHERE ruleset_id = ?1 AND from_ruleset = ?2 AND scorer = ?3
      ON CONFLICT (ruleset_id, from_ruleset) DO UPDATE SET scorer = excluded.scorer, samples = excluded.samples,
        differing = excluded.differing, checked_by = excluded.checked_by, checked_at = excluded.checked_at`)
      .bind(ruleset.id, from, ruleset.scorer, staffName(who), context.now),
    audit(context, who, { action: 'ruleset.check', subjectKind: 'ruleset', subjectId: ruleset.id,
      data: { from, samples: results.length, scenarios: scenarios.size, differing: differing.slice(0, 20) } }),
  ])
  return json(compared)
}

export const routes: Route[] = [
  ['GET', '/admin/rulesets/:id/samples', checkSamples],
  ['POST', '/admin/rulesets/:id/verify', recordCheck],
]
