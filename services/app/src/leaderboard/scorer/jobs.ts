/*
  Author: Runor Ewhro
  description: the scorer's units of work. a job message is one build's interactive cells, scored in parallel on the
               scoring pool (pool.ts) when available; a group message is one cell of many builds sharing a program.
               messages include the builds' snapshots, and queue.ts returns the results to the builds' board.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { ScorerEnv } from '../../env.ts'
import type { CellResult } from '../shared/board.ts'
import type { GroupMessage, JobCell, JobMessage } from '../shared/messages.ts'
import { fromBase64 } from '../../platform/shared/codec.ts'
import { unpackSnapshot } from '../shared/snapshotPack.ts'
import { cellResult } from './result.ts'
import { ownStats, LocalScorerUnavailable, nodeScorer, scoreBuilds, timingOf } from './score.ts'
import type { ScorerServices } from './session.ts'

const snapshotOf = (snap: string): BuildSnapshot => unpackSnapshot(fromBase64(snap))

// one cell of a job: its score, with the card's own stats on the job's first cell when requested. a lean cell (off
// the build's ranked weapons) is scored without its breakdown or DPR
export async function scoreCell(env: ScorerEnv, job: JobMessage, cell: JobCell, services: ScorerServices = {}): Promise<CellResult> {
  const snapshot = snapshotOf(job.snap)
  const target = { rid: job.rid, key: cell.key }
  // a worker's clock advances only on i/o, so this reads the last i/o time and the read after scoring closes the span
  const started = Date.now()
  const { scores: [score], runner } = await scoreBuilds(env, target, [snapshot],
    { detail: cell.lean ? 'score' : 'full', lane: 'interactive', checks: false }, services)
  const result = cellResult({ rs: job.rs, local: job.local, gen: job.gen, cell: cell.cell, key: cell.key }, score)
  if (job.cs && cell.cell === job.cells[0].cell) {
    const stats = await ownStats(env, target, snapshot)
    if (stats !== undefined) result.cardStats = stats
  }
  result.timing = timingOf(score, 'interactive', runner, Math.max(0, Date.now() - started))
  return result
}

// score one cell of a job on the pool's objects or in this isolate (scoreCell)
export type CellScorer = (env: ScorerEnv, job: JobMessage, cell: JobCell, services: ScorerServices) => Promise<CellResult>

// a job's cells, each scored by `scoreOne`, in parallel when `sideBySide` (the pool's objects, or the local scorer's
// threads), else in sequence. failed cells are returned for another send; when every cell fails, the first error is
// thrown and the whole job retries
export async function scoreJob(env: ScorerEnv, job: JobMessage, services: ScorerServices = {}, scoreOne: CellScorer = scoreCell,
  sideBySide = !!nodeScorer(env, services)): Promise<{ results: CellResult[]; failed: JobCell[] }> {
  const results: CellResult[] = []
  const failed: JobCell[] = []
  let first: unknown = null
  const one = async (cell: JobCell) => {
    try {
      results.push(await scoreOne(env, job, cell, services))
    } catch (error) {
      if (error instanceof LocalScorerUnavailable) throw error
      console.error('score failed', `${job.res}:${job.local}@${job.rid}:${cell.key}`, error)
      first ??= error
      failed.push(cell)
    }
  }
  if (sideBySide) await Promise.all(job.cells.map(one))
  else for (const cell of job.cells) await one(cell)
  if (!results.length && first) throw first
  return { results, failed }
}

// detail of bulk group scores: lean (no breakdown until a board page or build requests it) unless LB_LEAN_BULK is '0'
const bulkDetail = (env: Pick<ScorerEnv, 'LB_LEAN_BULK'>): 'full' | 'lean' => env.LB_LEAN_BULK === '0' ? 'full' : 'lean'

// a group of this many builds or more records one build's timing in this many
const TIMING_SAMPLE = 20

// one cell of every build in a group, each with its own result. a build whose reused program or compiled measure
// failed a check is logged, and its score uses its own program and the replay
export async function scoreGroup(env: ScorerEnv, message: GroupMessage, services: ScorerServices = {},
  detail: 'full' | 'lean' = bulkDetail(env)): Promise<CellResult[]> {
  const snapshots = message.builds.map((build) => snapshotOf(build.snap))
  const started = Date.now()
  const { scores, runner } = await scoreBuilds(env, message, snapshots, { detail, lane: 'bulk', checks: true }, services)
  const wallMs = Math.round(Math.max(0, Date.now() - started) / message.builds.length)
  // large groups time one build in TIMING_SAMPLE from a random start, because the first build includes the group's
  // compile; a rollout writes a twentieth of the timing rows
  const sampled = message.builds.length >= TIMING_SAMPLE ? Math.floor(Math.random() * TIMING_SAMPLE) : -1
  const results: CellResult[] = []
  for (const [index, build] of message.builds.entries()) {
    const score = scores[index]
    if (score.programMismatch) console.error(`program key mismatch: ${score.scenarioId} build ${build.local}; the scenario no longer shares programs`)
    if (score.damageMismatch) console.error(`compiled damage mismatch: ${score.scenarioId} build ${build.local}; the group was replayed`)
    const result = cellResult({ rs: message.rs, local: build.local, gen: build.gen, cell: message.cell, key: message.key }, score)
    if (build.cs) {
      const stats = await ownStats(env, message, snapshots[index])
      if (stats !== undefined) result.cardStats = stats
    }
    if (sampled < 0 || index % TIMING_SAMPLE === sampled) result.timing = timingOf(score, 'bulk', runner, wallMs)
    results.push(result)
  }
  return results
}
