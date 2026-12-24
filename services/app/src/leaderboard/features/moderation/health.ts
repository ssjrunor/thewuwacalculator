/*
  Author: Runor Ewhro
  description: GET /admin/health: pipeline health over the last `hours` (default 24), from D1, each active board and
               the registry shards.
*/

import { authorize } from '../../../platform/auth/staff.ts'
import { json, clampedInt } from '../../../platform/http/envelope.ts'
import type { ApiEnv } from '../../../env.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import { openRollouts } from '../../db/rollouts.ts'
import { rulesetResonators } from '../../db/rulesets.ts'
import { ALL_SHARDS, boardOf, shardStub } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import type { RefusedSubmission } from '../../submissions/registry.ts'
import { type JobTotals, rulesetJobs } from '../upkeep/boards.ts'
import { STUCK_PENDING_MS } from '../read/queue.ts'
import { HOUR_MS } from '../../../platform/shared/time.ts'

// the refusals from a submission's read: its uid or build was unreadable, or every attempt failed
const READ_REFUSALS = ['uid_unreadable', 'unreadable', 'incomplete_build', 'read_failed'] as const
// maximum number of recent refused submissions in the report
const RECENT_REFUSED = 10

type Counts = Record<string, number>

interface HealthReport {
  windowHours: number
  deadLetters: Counts
  scoring: { rulesetId: string | null; fingerprint: string | null; jobs: JobTotals | null; errorRows: number
    overPerfect: { n: number; scores: Array<{ buildId: string; scenarioId: string; score: number }> } }
  // refused: submissions the reader refused or failed on in the window, counted per reason, with the newest of them
  cards: { stuckPending: number; refused: Counts; recentRefused: RefusedSubmission[] }
  rollout: { rulesetId: string; startedAt: number; jobs: JobTotals } | null
  boards: Array<Awaited<ReturnType<ReturnType<typeof boardOf>['health']>>>
  reports: { open: number }
  sessions: { live: number }
}

async function healthReport(env: Pick<ApiEnv, 'DB' | 'BOARDS' | 'CARD_REGISTRY'>, now: number, hours = 24): Promise<HealthReport> {
  const db = env.DB
  const since = now - hours * HOUR_MS
  const live = await liveRulesetId(db)
  const [deadLetters, reports, sessions, fingerprint, [open]] = await Promise.all([
    db.prepare(`SELECT action AS key, COUNT(*) AS n FROM audit_log WHERE at >= ? AND action LIKE '%.dead_letter' GROUP BY action`)
      .bind(since).all<{ key: string; n: number }>().then(({ results }) => Object.fromEntries(results.map((row) => [row.key, row.n]))),
    db.prepare(`SELECT COUNT(*) AS n FROM reports WHERE status = 'open'`).first<number>('n'),
    db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ? AND revoked_at IS NULL').bind(now).first<number>('n'),
    live ? db.prepare('SELECT fingerprint FROM rulesets WHERE id = ?').bind(live).first<string | null>('fingerprint') : Promise.resolve(null),
    openRollouts(db),
  ])
  const resonators = [...new Set([...live ? await rulesetResonators(db, live) : [], ...open ? await rulesetResonators(db, open.ruleset_id) : []])]
  const [jobs, rolling, boards] = await Promise.all([
    live ? rulesetJobs(env, live, { force: false }) : Promise.resolve(null),
    open ? rulesetJobs(env, open.ruleset_id, { force: false }) : Promise.resolve(null),
    Promise.all(resonators.map((id) => boardOf(env, id).health(Number(id)))),
  ])
  // a submission pending this long after its fetch has lost its read, and maintenance queues it again
  const [stuck, refusals] = await Promise.all([
    Promise.all(ALL_SHARDS.map((shard) => shardStub(env, shard).stuckPending(shard, now - STUCK_PENDING_MS, 1000))),
    Promise.all(ALL_SHARDS.map((shard) => shardStub(env, shard).refusals(shard, since, READ_REFUSALS, RECENT_REFUSED))),
  ])
  const refused: Counts = {}
  for (const { counts } of refusals) for (const [reason, n] of Object.entries(counts)) refused[reason] = (refused[reason] ?? 0) + n
  const recentRefused = refusals.flatMap((shard) => shard.recent).sort((a, b) => b.at - a.at).slice(0, RECENT_REFUSED)
  const overPerfect = boards.flatMap((board) => board.overPerfect.scores).sort((a, b) => b.score - a.score).slice(0, 5)
  return {
    windowHours: hours, deadLetters,
    scoring: { rulesetId: live, fingerprint: fingerprint ?? null, jobs, errorRows: boards.reduce((sum, board) => sum + board.errorRows, 0),
      overPerfect: { n: boards.reduce((sum, board) => sum + board.overPerfect.n, 0), scores: overPerfect } },
    cards: { stuckPending: stuck.reduce((sum, submissions) => sum + submissions.length, 0), refused, recentRefused },
    rollout: open && rolling ? { rulesetId: open.ruleset_id, startedAt: open.started_at, jobs: rolling } : null,
    boards, reports: { open: reports ?? 0 }, sessions: { live: sessions ?? 0 },
  }
}

export async function health(context: RouteContext): Promise<Response> {
  await authorize(context, 'health.read')
  const hours = clampedInt(context.url.searchParams, 'hours', 24, 24 * 30)
  return json(await healthReport(context.env, context.now, hours))
}

// GET /admin/timings?hours=: scoring time from every board's recorded timings (24 hours by default, 14 days at most):
// per scenario its count, mean, p50, p95 and max, anchor sources and mean per stage, slowest total first, with
// overall totals
export async function timings(context: RouteContext): Promise<Response> {
  await authorize(context, 'health.read')
  const { env, now } = context
  const hours = clampedInt(context.url.searchParams, 'hours', 24, 24 * 14)
  const live = await liveRulesetId(env.DB)
  const open = (await openRollouts(env.DB))[0]
  const resonators = [...new Set([...live ? await rulesetResonators(env.DB, live) : [], ...open ? await rulesetResonators(env.DB, open.ruleset_id) : []])]
  const rows = (await Promise.all(resonators.map((id) => boardOf(env, id).timings(Number(id), now - hours * HOUR_MS)))).flat()
  const byKey = new Map<string, typeof rows>()
  for (const row of rows) {
    const key = row.key ?? '(ended ruleset)'
    byKey.set(key, [...byKey.get(key) ?? [], row])
  }
  const at = (sorted: number[], fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
  const scenarios = [...byKey].map(([key, group]) => {
    const ms = group.map((row) => row.ms).sort((a, b) => a - b)
    const anchors: Record<string, number> = {}
    const stages: Record<string, number> = {}
    for (const row of group) {
      anchors[row.anchor ?? 'none'] = (anchors[row.anchor ?? 'none'] ?? 0) + 1
      for (const [stage, spent] of Object.entries(row.stages ? JSON.parse(row.stages) as Record<string, number> : {})) stages[stage] = (stages[stage] ?? 0) + spent
    }
    for (const stage of Object.keys(stages)) stages[stage] = Math.round(stages[stage] / group.length)
    const total = ms.reduce((sum, value) => sum + value, 0)
    return { key, n: group.length, totalMs: Math.round(total), meanMs: Math.round(total / group.length), p50Ms: at(ms, 0.5), p95Ms: at(ms, 0.95),
      maxMs: ms[ms.length - 1], anchors, stages }
  }).sort((a, b) => b.totalMs - a.totalMs)
  const all = rows.map((row) => row.ms).sort((a, b) => a - b)
  const total = all.reduce((sum, value) => sum + value, 0)
  return json({ windowHours: hours, cells: rows.length, totalMs: Math.round(total), meanMs: rows.length ? Math.round(total / rows.length) : 0,
    p50Ms: all.length ? at(all, 0.5) : 0, p95Ms: all.length ? at(all, 0.95) : 0, scenarios })
}

export const routes: Route[] = [
  ['GET', '/admin/health', health],
  ['GET', '/admin/timings', timings],
]
