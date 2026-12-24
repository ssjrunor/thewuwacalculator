/*
  Author: Runor Ewhro
  description: runs commands across boards: the upkeep of each board with scoring work, and a catalog sync of every
               board of a ruleset with a count of its jobs.
*/

import type { ApiEnv } from '../../../env.ts'
import { STALL_MS } from '../../board/alarm.ts'
import { openRollouts } from '../../db/rollouts.ts'
import { liveRulesetId, resonatorsOf, rulesetResonators } from '../../db/rulesets.ts'
import { boardOf } from '../../shared/stubs.ts'

export interface JobTotals {
  scoring: number
  scored: number
  failed: number
  // builds with an errored cell (stalled, dead-lettered, or thrown by the scorer), whose jobs count as scored
  errored: number
  // stored builds on the counted boards
  builds: number
  // boards whose rollout walk is finished and whose entries are written
  settled: number
  // boards with the ruleset installed, of those it scores; a carried board counts as installed
  installed: number
  // unchanged boards, carried over at go-live (leaderboard/features/rulesets/carry.ts)
  carried: number
  boards: number
}

// sync every board the ruleset scores with the catalog; returns their job totals
export async function rulesetJobs(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, { force = true } = {}): Promise<JobTotals> {
  const resonators = await rulesetResonators(env.DB, rulesetId)
  const each = await Promise.all(resonators.map((id) => boardOf(env, id).jobs(Number(id), rulesetId, { force })))
  const totals: JobTotals = { scoring: 0, scored: 0, failed: 0, errored: 0, builds: 0, settled: 0, installed: 0, carried: 0, boards: resonators.length }
  for (const jobs of each) {
    if (!jobs) continue
    totals.installed += 1
    if (jobs.carried) totals.carried += 1
    if (jobs.settled) totals.settled += 1
    totals.scoring += jobs.scoring
    totals.scored += jobs.scored
    totals.failed += jobs.failed
    totals.errored += jobs.errored
    totals.builds += jobs.builds
  }
  return totals
}

// sync every board the ruleset scores with the catalog
export async function syncBoards(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string): Promise<void> {
  await rulesetJobs(env, rulesetId)
}

// every board has the ruleset, a job for each stored build, its entries written and no open job
export const rolledOut = (totals: JobTotals) =>
  totals.installed === totals.boards && totals.settled === totals.boards && totals.scoring === 0

export interface BoardSweep {
  boards: number
  unsent: number
  resumed: number
  abandoned: number
  // changes waiting for D1 after the pass, and boards that did not respond
  outbox: number
  unreachable: number
  // boards still sending their rows to D1 again
  resending: number
}

// boards with scoring work: those of the live ruleset and any rolling ruleset
async function activeBoards(db: D1Database): Promise<string[]> {
  const rulesets = [await liveRulesetId(db), ...(await openRollouts(db)).map((rollout) => rollout.ruleset_id)]
  return resonatorsOf(db, rulesets.filter((id): id is string => !!id))
}

// run every active board's upkeep: catalog, unsent and stalled jobs, detail objects, outbox
export async function sweepBoards(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, stallMs = STALL_MS, { resend = false } = {}): Promise<BoardSweep> {
  const boards = await activeBoards(env.DB)
  const reports = await Promise.all(boards.map((id) => boardOf(env, id).upkeep(Number(id), stallMs, { resend })
    .catch((error) => { console.error('board upkeep failed', id, error); return null })))
  const total: BoardSweep = { boards: boards.length, unsent: 0, resumed: 0, abandoned: 0, outbox: 0, unreachable: 0, resending: 0 }
  for (const report of reports) {
    if (!report) { total.unreachable += 1; continue }
    total.outbox += report.outbox
    total.resending += report.resending ? 1 : 0
    total.unsent += report.unsent
    total.resumed += report.resumed
    total.abandoned += report.abandoned
  }
  return total
}
