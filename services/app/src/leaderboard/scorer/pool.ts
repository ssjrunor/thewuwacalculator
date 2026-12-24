/*
  Author: Runor Ewhro
  description: the scoring pool: Durable Objects that each score one cell of a new build's job, on separate isolates
               in parallel.
*/

// a worker invocation has one thread, and a queue starts no extra invocations for a burst of a few messages. measured
//   2026-12-11: 20 cpu-bound objects took as long as one, on 19 isolates, and objects evicted after 35 s idle started
//   in about 70 ms
// objects are named per ruleset and slot, and a loaded one reuses its scoring session

import { DurableObject } from 'cloudflare:workers'
import type { ScorerEnv } from '../../env.ts'
import type { CellResult } from '../shared/board.ts'
import type { JobCell, JobMessage } from '../shared/messages.ts'
import { scoreCell, type CellScorer } from './jobs.ts'
import { settleWrites } from './session.ts'

// objects per ruleset. a build uses one slot per cell (20 on most boards) from a random start, so concurrent builds
// mostly use different objects
export const POOL_SLOTS = 40

export class ScorePool extends DurableObject<ScorerEnv> {
  // scores one cell of a job, as the consumer does (jobs.ts scoreCell), and writes its generated programs after
  // responding
  async score(job: JobMessage, cell: JobCell): Promise<CellResult> {
    try {
      return await scoreCell(this.env, job, cell)
    } finally {
      this.ctx.waitUntil(settleWrites())
    }
  }
}

// a job's cells on the pool, each on its own object (the ruleset's slot `start + index`); scoreJob sends a failed
// cell again
export function pooledCells(pool: DurableObjectNamespace<ScorePool>, rulesetId: string,
  start = Math.floor(Math.random() * POOL_SLOTS)): CellScorer {
  let next = start
  return (_env, job, cell) => pool.get(pool.idFromName(`${rulesetId}:${next++ % POOL_SLOTS}`)).score(job, cell) as Promise<CellResult>
}
