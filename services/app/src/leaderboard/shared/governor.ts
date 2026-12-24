/*
  Author: Runor Ewhro
  description: what boards and the scorer exchange with the rollout governor (leaderboard/features/rulesets/governor): the budget a
               board runs its rollout work under, and the reports the budget is set from.
*/

// a board outside a governed rollout runs the idle budget
// a board reports only while it has rollout work, at most every REPORT_MS, and uses its last budget when the governor
//   does not answer

import type { ObjectBindings } from '../../env.ts'

// the governor is one object for the whole service
const GOVERNOR_NAME = 'rollouts'

export function governorOf(env: Pick<ObjectBindings, 'GOVERNOR'>) {
  return env.GOVERNOR ? env.GOVERNOR.get(env.GOVERNOR.idFromName(GOVERNOR_NAME)) : null
}

// the least time between two reports of one board
export const REPORT_MS = 10_000

export interface BoardBudget {
  // open bulk jobs a rolling ruleset or walk may hold on this board, and builds admitted per alarm
  openJobs: number
  slice: number
  // ms staged bulk cells wait for more builds of their program; null uses the board's own wait
  groupWaitMs: number | null
  // the target length of one heavy step, and the share of the thread heavy steps may take (pace.ts)
  stepMs: number
  duty: number
  // D1 batches sent from the outbox per pass
  outboxRounds: number
  // set by the governor during a rollout it runs
  governed: boolean
}

export const IDLE_BUDGET: BoardBudget = {
  openJobs: 2_000, slice: 300, groupWaitMs: null, stepMs: 50, duty: 0.5, outboxRounds: 20, governed: false,
}

// one board's state since its last report
export interface BoardReport {
  resonator: number
  // open bulk jobs over its rolling rulesets and walks, and the ms since the stalest of them last moved
  open: number
  oldestMs: number
  // finished jobs (scored or failed) on its rolling rulesets, counted from their start
  done: number
  // ms of the thread spent on recording scores, fan-outs and heavy steps, and the ms the report covers
  busyMs: number
  spanMs: number
  // changes waiting for D1, and the outbox batches sent: their count, total ms and failures
  outbox: number
  d1Batches: number
  d1Ms: number
  d1Errors: number
  // whether it still rechecks standings after a go-live, and still removes a retired ruleset's tables
  standings: boolean
  retiring: boolean
}

// the scorer's failures since its last report, by board
export interface ScorerReport {
  // deliveries a board refused because it was overloaded, and other failed deliveries
  overloaded: Record<string, number>
  failed: Record<string, number>
  // messages that failed to score
  errors: number
}
