/*
  Author: Runor Ewhro
  description: consumes lb-score and lb-score-bulk: new builds' jobs, groups sharing a program, and rollouts' reuse
               offers (reuse.ts).
*/

// a batch's results go to their boards in one call per board, and a message is acked after its board records them
// a message that keeps failing while storage works, or fails every attempt (lb-score-dlq), records its cells as errors,
//   so their jobs finish on the scored cells; a failed reuse offer returns every cell to its board for group scoring.
//   while storage is down messages wait for another attempt
// a batch with refused deliveries or failed messages reports them to the rollout governor (leaderboard/shared/governor.ts), which
//   slows the boards that refused

import { RulesetError, ScoringDataConflict } from '@lb/scoring'
import type { ScorerEnv } from '../../env.ts'
import { boardOf } from '../shared/stubs.ts'
import { governorOf } from '../shared/governor.ts'
import {
  cellsOf, isGroupMessage, isJobMessage, isReuseMessage, isScoreMessage, jobOfCell, scenarioIdOf, type JobMessage, type ReuseMessage,
  type ScoreMessage,
} from '../shared/messages.ts'
import { auditStatement } from '../../platform/db/audit.ts'
import { backoffSeconds, failsForGood, storageUp } from '../../platform/shared/retry.ts'
import { formatBuildId } from '../../platform/shared/ids.ts'
import type { CellResult, RescoreRequest, Lane } from '../shared/board.ts'
import { scoreGroup, scoreJob } from './jobs.ts'
import { pooledCells } from './pool.ts'
import { reuseCells, type ReuseOutcome } from './reuse.ts'
import { LocalScorerUnavailable, nodeScorer } from './score.ts'
import { settleWrites, substituted, type ScorerServices } from './session.ts'

export const SCORE_DLQ = 'lb-score-dlq'
// wall time a deployed batch runs before returning its remaining messages, well inside the 5 minute cpu cap
const BATCH_BUDGET_MS = 120_000
// local dev: seconds before a message is sent again to an unresponsive local scorer
const SCORER_WAIT_S = 30
const laneQueue = (env: Pick<ScorerEnv, 'SCORE_QUEUE' | 'SCORE_BULK_QUEUE'>, lane: Lane | undefined) =>
  lane === 'bulk' ? env.SCORE_BULK_QUEUE ?? env.SCORE_QUEUE : env.SCORE_QUEUE

// a message's results for its board and, for a reuse offer, the cells the board sends again in groups
type Scored = { message: Message<unknown>; body: ScoreMessage; results: CellResult[]; rescore?: RescoreRequest[] }

// a reuse offer's unreused cells, returned to the board
const rescoreOf = (body: ReuseMessage, cells: Array<{ cell: number }>): RescoreRequest[] =>
  cells.length ? [{ rs: body.rs, local: body.local, gen: body.gen, cells: cells.map((cell) => cell.cell) }] : []

const labelOf = (body: ScoreMessage) => isGroupMessage(body) ? `${body.builds.length} builds of ${body.res}@${body.rid}:${body.key}`
  : `${formatBuildId({ resonator: body.res, local: body.local })}@${body.rid}: ${body.cells.length} cells`

// a batch's failures for the governor
interface Failures { overloaded: Record<string, number>; failed: Record<string, number>; errors: number }

// a Durable Object refuses calls past its queue with an overloaded error
const overloadedError = (error: unknown) => error instanceof Error && /overloaded|too many requests queued/i.test(error.message)

// send each board its results (and cells to score) in one call; a failed board's messages are retried
async function deliver(env: ScorerEnv, scored: Scored[], failures: Failures): Promise<void> {
  const byBoard = new Map<number, Scored[]>()
  for (const entry of scored) byBoard.set(entry.body.res, [...byBoard.get(entry.body.res) ?? [], entry])
  await Promise.all([...byBoard].map(async ([resonator, entries]) => {
    try {
      await boardOf(env, resonator).recordScores(resonator, entries.flatMap((entry) => entry.results),
        entries.flatMap((entry) => entry.rescore ?? []))
    } catch (error) {
      console.error('recording scores failed', resonator, error)
      const counts = overloadedError(error) ? failures.overloaded : failures.failed
      counts[resonator] = (counts[resonator] ?? 0) + 1
      for (const entry of entries) entry.message.retry({ delaySeconds: backoffSeconds(entry.message.attempts) })
      return
    }
    for (const entry of entries) entry.message.ack()
  }))
}

// a job's results, with its cells on the scoring pool (pool.ts) when the scorer has one and runs in workers; each
// failed cell is sent back as its own job message
async function jobResults(env: ScorerEnv, body: JobMessage, services: ScorerServices): Promise<CellResult[]> {
  const pool = env.SCORE_POOL && !nodeScorer(env, services) && !substituted(services) ? env.SCORE_POOL : null
  const { results, failed } = pool ? await scoreJob(env, body, services, pooledCells(pool, body.rid), true) : await scoreJob(env, body, services)
  if (failed.length) await laneQueue(env, undefined).sendBatch(failed.map((cell) => ({ body: jobOfCell(body, cell), delaySeconds: 30 })))
  return results
}

// a rollout's reuse offer: send the reused cells to the board and return the rest to be scored
async function reuseOne(env: ScorerEnv, message: Message<unknown>, body: ReuseMessage, services: ScorerServices, scored: Scored[],
  failures: Failures) {
  const build = formatBuildId({ resonator: body.res, local: body.local })
  let outcome: ReuseOutcome
  try {
    outcome = await (services.reuse ?? reuseCells)(env, body)
  } catch (error) {
    console.error('reuse failed', `${build}@${body.fid}->${body.rid}`, error)
    failures.errors += 1
    if (!await failsForGood(error, message.attempts, () => storageUp(env.DB, env.LB_DATA))) {
      message.retry({ delaySeconds: backoffSeconds(message.attempts) })
      return
    }
    outcome = { results: [], rescore: body.cells, kept: 0, rescaled: 0 }
  }
  console.log(`reuse ${build} ${body.fid} -> ${body.rid}: ${outcome.kept} kept, ${outcome.rescaled} rescaled, ${outcome.rescore.length} to score`)
  scored.push({ message, body, results: outcome.results, rescore: rescoreOf(body, outcome.rescore) })
}

// malformed input is acked at once; a scored message is acked only after its board recorded it
export async function consumeScores(batch: MessageBatch<unknown>, env: ScorerEnv, services: ScorerServices = {}): Promise<void> {
  const scored: Scored[] = []
  const failures: Failures = { overloaded: {}, failed: {}, errors: 0 }
  const one = async (message: Message<unknown>) => {
    const body = message.body
    if (isReuseMessage(body)) {
      await reuseOne(env, message, body, services, scored, failures)
      return
    }
    if (!isGroupMessage(body) && !isJobMessage(body)) {
      console.error('dropping malformed score message', body)
      message.ack()
      return
    }
    try {
      scored.push({ message, body, results: isGroupMessage(body) ? await scoreGroup(env, body, services) : await jobResults(env, body, services) })
    } catch (error) {
      // the local scorer is down: send the message again as a new one, which uses no attempt
      if (error instanceof LocalScorerUnavailable) {
        await laneQueue(env, body.lane).send(body, { delaySeconds: SCORER_WAIT_S })
        message.ack()
        return
      }
      // a snapshot conflict retries in another isolate, and a scorer-version mismatch after a longer delay
      const waits = error instanceof ScoringDataConflict ? 60 : error instanceof RulesetError && error.code === 'version' ? 600 : null
      console.error('score failed', labelOf(body), error)
      failures.errors += 1
      if (waits == null && await failsForGood(error, message.attempts, () => storageUp(env.DB, env.LB_DATA))) {
        await settleDeadScores({ messages: [message] }, env)
        return
      }
      message.retry({ delaySeconds: waits ?? backoffSeconds(message.attempts) })
    }
  }
  // local dev sends a batch to the node scorer at once, which queues it (dev:full gives the bulk lane batches of 100;
  // tools/lib/devScorerConfig.mjs). a deployed isolate scores one message at a time and sends the rest of a batch
  // past the budget as new messages
  if (nodeScorer(env, services)) {
    await Promise.all(batch.messages.map(one))
  } else {
    const started = Date.now()
    for (const [index, message] of batch.messages.entries()) {
      if (index > 0 && Date.now() - started > BATCH_BUDGET_MS) {
        const rest = batch.messages.slice(index)
        const bodies = rest.map((m) => m.body).filter(isScoreMessage)
        for (const lane of ['interactive', 'bulk'] as const) {
          const sent = bodies.filter((body) => (body.lane ?? 'interactive') === lane)
          if (sent.length) await laneQueue(env, lane).sendBatch(sent.map((body) => ({ body })))
        }
        for (const m of rest) m.ack()
        break
      }
      await one(message)
    }
  }
  await deliver(env, scored, failures)
  // store the programs this batch generated after its results are on their boards
  await settleWrites()
  if (failures.errors || Object.keys(failures.overloaded).length || Object.keys(failures.failed).length) {
    await governorOf(env)?.scorer(failures).catch((error: unknown) => console.error('rollout governor not told', error))
  }
}

// record cells that failed for good (lb-score-dlq, consumeScores) as errors on their board, which finishes their jobs
export async function settleDeadScores(batch: Pick<MessageBatch<unknown>, 'messages'>, env: ScorerEnv, now = Date.now()): Promise<void> {
  const audits: D1PreparedStatement[] = []
  for (const message of batch.messages) {
    const body = message.body
    // a dead-lettered reuse offer returns every cell to the board for group scoring
    if (isReuseMessage(body)) {
      try {
        await boardOf(env, body.res).recordScores(body.res, [], rescoreOf(body, body.cells))
      } catch (error) {
        console.error('dead reuse not handed back', body.res, body.local, error)
        message.retry({ delaySeconds: backoffSeconds(message.attempts) })
        continue
      }
    } else if (isGroupMessage(body) || isJobMessage(body)) {
      // a dead-lettered group records an error cell per build, and a job one per cell
      const cells = cellsOf(body)
      try {
        for (const cell of cells) await boardOf(env, body.res).deadCell(body.res, cell)
      } catch (error) {
        console.error('dead cell not recorded', body.res, error)
        message.retry({ delaySeconds: backoffSeconds(message.attempts) })
        continue
      }
      // the counts in /admin/health
      for (const cell of cells) {
        audits.push(auditStatement(env.DB, { actorKind: 'system', actorId: null, action: 'score.dead_letter', subjectKind: 'build',
          subjectId: formatBuildId({ resonator: body.res, local: cell.local }),
          data: { ruleset: body.rid, scenario: scenarioIdOf({ rid: body.rid, key: cell.key }), attempts: message.attempts } }, now))
      }
    }
    message.ack()
  }
  if (audits.length) await env.DB.batch(audits)
}
