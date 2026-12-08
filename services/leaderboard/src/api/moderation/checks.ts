/*
  Author: Runor Ewhro
  description: a new scorer's check (lb verify): runs the new code on stored scores to find what a code change moves;
               a scorer hash only says whether the code is the same. for each scenario whose data a rollout leaves
               alone, the check sends the operator's tool stored live-ruleset scores whose builds together wear every
               sequence, main echo and set count found on the board (store.sampleScores), none wearing an echo or set
               whose data moved. the tool rescores them with the new scorer and posts the results a board at a time,
               and each part is compared with the board's numbers and the build's R2 detail object. the gear is first
               covered over the board's scenarios together, so one scenario's samples cover the others' gear, which is
               valid only while the whole board is alike: such a draw is compared before it is recorded, and a board
               where anything differs is drawn again with every scenario covering it all. per scenario (checkVerdict):
               `same` when every sample is alike, and a rollout reuses every score whose reads are unchanged;
               `program` when every sample whose program the new generator left unchanged is alike, and a rollout
               reuses the scores whose program is unchanged; `differs` for anything else or no samples, which are
               scored again (BoardDO.cellsOf reads the verdicts).
*/

import type { ScenarioScore } from '@lb/scoring'
import { HttpError, json, readJsonBody } from '../../lib/http.ts'
import { getRuleset, liveRulesetId } from '../../db/rulesets.ts'
import { formatBuildId, parseBuildId } from '../../lib/ids.ts'
import { toQ } from '../../lib/score.ts'
import { unpackSnapshot } from '../../lib/snapshotPack.ts'
import { cellResult } from '../../scorer/job.ts'
import { detailKey, fromBase64, gunzipJson, toBase64, type CellDetail, type DetailObject } from '../../scorer/messages.ts'
import { boardOf } from '../stubs.ts'
import type { RouteContext } from '../router.ts'
import { authorize, staffAudit as audit, staffName } from '../auth/staff.ts'
import { LEAN, type SampleCover } from '../../board/store.ts'
import { carrySide } from './carry.ts'
import type { ApiEnv } from '../../env.ts'

// the parts of a stored score a check compares: the board's numbers, then its detail
export const CHECKED_FIELDS = ['status', 'score', 'damage', 'flags', 'reason', 'stats', 'contribution', 'input', 'anchors', 'program'] as const
type Field = typeof CHECKED_FIELDS[number]

// samples drawn per scenario: at least (where the board has them), by default; and at most, by default and at the
// most a draw may ask for, however much gear is left uncovered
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

// a scenario's verdict from its check's tallies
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

// scenario keys by resonator with the same data fingerprint on both rulesets: the scenarios a data reuse applies to
async function samePairs(db: D1Database, to: string, from: string): Promise<Map<string, string[]>> {
  const { results } = await db.prepare(`SELECT n.resonator_id, substr(n.id, length(?1) + 2) AS key FROM scenarios n
      JOIN scenarios o ON o.ruleset_id = ?2 AND o.id = ?2 || substr(n.id, length(?1) + 1)
    WHERE n.ruleset_id = ?1 AND n.data_fingerprint IS NOT NULL AND n.data_fingerprint = o.data_fingerprint`)
    .bind(to, from).all<{ resonator_id: string; key: string }>()
  const pairs = new Map<string, string[]>()
  for (const row of results) pairs.set(row.resonator_id, [...pairs.get(row.resonator_id) ?? [], row.key])
  return pairs
}

// the echoes and sets whose units differ between two rulesets: builds wearing them differ for their data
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
// each scenario with unchanged data, chosen to cover what the board's builds wear (at least `per` and at most `max`
// each), each with its build snapshot and the new scenario id; `cover` is what covers it, the board's scenarios
// together ('board', the default) or each scenario ('scenario'); `resonator` limits the draw to one board. without
// units on both rulesets, which say what gear moved, nothing is drawn
export async function checkSamples(context: RouteContext): Promise<Response> {
  await authorize(context, 'rulesets.manage')
  const { env, url } = context
  const { ruleset, from } = await checkTarget(context)
  const count = (name: string, fallback: number) => Math.max(1, Math.min(MAX_PER_SCENARIO, Number(url.searchParams.get(name) ?? fallback) || fallback))
  const per = count('per', PER_SCENARIO)
  const max = Math.max(per, count('max', COVER_SCENARIO))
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

// whether a stored score's program hash says anything about a fresh one's: not when both have one, hashed
// differently. such a score is judged by its other parts and never counts as an unchanged program
export const programsCompare = (stored: StoredScore['detail'], fresh: StoredScore['detail']): boolean =>
  !stored?.program || !fresh?.program || (stored.programV ?? 1) === (fresh.programV ?? 1)

// returns the checked parts of a fresh score that differ from the stored one. a ruleset id appears in a score only as
// a scenario id prefix ('<ruleset>:...'), so that prefix is mapped to the stored ruleset's; matches inside other text
// (a short id in a stats string) are left as they are. the input's own scenario is compared by its key: a score
// reused through earlier rollouts names the ruleset it was scored on. `sameProgram` is true only where the hashes
// show it
export function compareScores(stored: StoredScore, score: ScenarioScore, key: string, to: string, from: string): { fields: Field[]; sameProgram: boolean } {
  const fresh = cellResult({ local: 0, gen: 0, rs: 0, cell: 0, key }, score)
  const detail = JSON.parse(fresh.detail ?? 'null') as CellDetail | null
  const prefix = new RegExp(`(?<![\\w.-])${to.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'g')
  const text = (value: unknown) => JSON.stringify(value ?? null).replace(prefix, `${from}:`)
  // contribution.team comes from the same run for display; a stored score without it is compared without it
  const contribution = detail?.contribution && !stored.detail?.contribution?.team
    ? { ...detail.contribution, team: undefined } : detail?.contribution
  // a lean score (scored in bulk) has no breakdown or peaks yet: those are compared only where both scores have them
  const lean = ((fresh.flags | stored.flags) & LEAN) !== 0
  const shown = (value: unknown) => lean ? null : value
  const input = (value: CellDetail['input'] | undefined) => value && {
    ...value,
    ...(value.scenarioId?.endsWith(`:${key}`) ? { scenarioId: key } : {}),
    ...(lean && value.members ? { members: value.members.map((member) => ({ ...member, controls: undefined })) } : {}),
  }
  const now: Record<Field, unknown> = {
    status: fresh.status, score: fresh.score == null ? null : toQ(fresh.score), damage: fresh.damage, flags: fresh.flags & ~LEAN, reason: fresh.reason,
    stats: fresh.stats ? toBase64(fresh.stats) : null,
    contribution: text(shown(contribution)), input: text(input(detail?.input)), anchors: text(detail?.anchors), program: detail?.program ?? null,
  }
  const then: Record<Field, unknown> = {
    status: stored.status, score: stored.score == null ? null : toQ(stored.score), damage: stored.damage, flags: stored.flags & ~LEAN,
    reason: stored.reason, stats: stored.stats,
    contribution: text(shown(stored.detail?.contribution)), input: text(input(stored.detail?.input)), anchors: text(stored.detail?.anchors),
    program: stored.detail?.program ?? null,
  }
  const comparable = programsCompare(stored.detail, detail)
  const fields = CHECKED_FIELDS.filter((field) => now[field] !== then[field] && (field !== 'program' || comparable))
  return { fields, sameProgram: comparable && !fields.includes('program') }
}

// what a rollout from `from` to `to` reuses of the stored programs (program_namespaces): with the same generator, all
// of them; with a new one whose check scored every sample to an unchanged program, all of them too, under the
// namespace the replaced generator stored them in; else none, and the new generator stores its own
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
  // back to the generator whose namespace it is: it keys under its own hash
  if (namespace === next) return { programs: 'kept', statements: [db.prepare(`DELETE FROM program_namespaces WHERE generator = ?`).bind(next)] }
  return { programs: 'kept', statements: [db.prepare(`INSERT INTO program_namespaces (generator, namespace, ruleset_id, at) VALUES (?, ?, ?, ?)
    ON CONFLICT (generator) DO UPDATE SET namespace = excluded.namespace, ruleset_id = excluded.ruleset_id, at = excluded.at`)
    .bind(next, namespace, to, now)] }
}

// POST /admin/rulesets/:id/verify { from, scorer, record, results: [{ buildId, scenarioId, result }] }: compares the
// ruleset scorer's results for a sample (checkSamples) with the scores stored on `from` and records the check, unless
// `record` is false, which only compares. only the
// ruleset's own scorer may check it, and only on scenarios with unchanged data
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
  // a build a rollout kept whole reads an earlier ruleset's object (storedCell names it)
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
    // a sample whose program the new generator left unchanged reflects evaluation alone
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
  // a scenario's verdict is what this post found of it, so checking a board again replaces that board's verdicts; the
  // totals are summed from the verdicts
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
