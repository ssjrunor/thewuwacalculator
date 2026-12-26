/*
  Author: Runor Ewhro
  description: a governed rollout's run: its phases from announcement to cleanup, its progress and estimate, and its
               text for players (the notice) and staff (alerts).
*/

// scheduled: announced, waiting for its start. starting: the notice is on, waiting for it to spread before the rollout
//   begins. scoring: boards walk and score. settling: every build is scored and boards write their entries. held: some
//   builds ended in errors. flipping: the ruleset goes live. after: still in the window, boards recheck standings and
//   drain D1. cleanup: players are back, boards remove the old ruleset's tables. done and aborted end the run
// a window is read-only from its start until after; a background run stays open throughout

import type { Profile } from './control.ts'
import type { BeginResult } from '../rollouts.ts'
import { MINUTE_MS } from '../../../../platform/shared/time.ts'

export type Phase = 'scheduled' | 'starting' | 'scoring' | 'settling' | 'held' | 'flipping' | 'after' | 'cleanup' | 'done' | 'aborted'

// phases whose boards run under the run's budget; the others run the idle budget
export const GOVERNED: ReadonlySet<Phase> = new Set(['scoring', 'settling', 'held', 'flipping', 'after'])
// phases before go-live, which an abort can still undo
export const ABORTABLE: ReadonlySet<Phase> = new Set(['scheduled', 'starting', 'scoring', 'settling', 'held'])
// phases inside the window, which can overrun it
export const IN_WINDOW: ReadonlySet<Phase> = new Set(['starting', 'scoring', 'settling', 'held', 'flipping', 'after'])
// phases after which a new rollout may be scheduled
export const FINISHED: ReadonlySet<Phase> = new Set(['cleanup', 'done', 'aborted'])

export interface ScheduleRequest {
  rulesetId: string
  force: boolean
  keep: boolean
  // the start, now when null; the window's planned length, from the estimate when null
  at: number | null
  windowMs: number | null
  background: boolean
  startedBy: string
}

export interface Progress {
  done: number
  total: number
  // builds a second, a moving average
  rate: number
  etaAt: number | null
  at: number
}

export interface Run {
  rulesetId: string
  profile: Profile
  paused: boolean
  force: boolean
  keep: boolean
  startedBy: string
  scheduledAt: number
  startsAt: number
  windowMs: number
  estimateMs: number | null
  phase: Phase
  // when each phase began, and when players came back
  phases: Partial<Record<Phase | 'reopened', number>>
  noticeId: string | null
  // when the window's notice was on long enough to have reached every location
  spreadUntil: number | null
  began: BeginResult | null
  progress: Progress
  // finished builds when scoring began, for the mean rate
  doneAtBegin: number | null
  peakRate: number
  bottleneck: string
  bottlenecks: Array<[number, string]>
  overloaded: number
  d1PeakMs: number
  overrunAlertAt: number | null
  error: string | null
  recordedAt: number
}

// the staff view of a rollout: the run, and each board's budget and last report
export interface RunView {
  run: Run | null
  boards: Array<{ resonator: number; openJobs: number; outboxRounds: number; reason: string | null; open: number | null; duty: number | null
    oldestMs: number | null; standings: boolean | null; at: number | null }>
  now: number
}

export const emptyProgress = (): Progress => ({ done: 0, total: 0, rate: 0, etaAt: null, at: 0 })

// the progress after a count: the rate moves toward the latest pace, and the finish follows the rate
export function progressed(previous: Progress, done: number, total: number, now: number): Progress {
  const seconds = (now - previous.at) / 1000
  if (previous.at === 0 || seconds <= 0) return { done, total, rate: previous.rate, etaAt: previous.etaAt, at: now }
  const pace = Math.max(0, done - previous.done) / seconds
  const rate = previous.rate === 0 ? pace : previous.rate * 0.7 + pace * 0.3
  const etaAt = rate > 0 ? now + Math.round(Math.max(0, total - done) / rate * 1000) : null
  return { done, total, rate, etaAt, at: now }
}

const DEFAULT_WINDOW_MS = 60 * MINUTE_MS
const MIN_WINDOW_MS = 15 * MINUTE_MS

// the expected length of scoring `builds` builds at the mean rate of earlier runs, or null without one
export function estimateOf(builds: number, rates: number[]): number | null {
  const known = rates.filter((rate) => rate > 0)
  if (!known.length || builds <= 0) return null
  const rate = known.reduce((sum, value) => sum + value, 0) / known.length
  return Math.round(builds / rate * 1000)
}

// a window's planned length: half again the estimate plus ten minutes for go-live, at least fifteen minutes, and an
// hour without an estimate
export const windowFor = (estimateMs: number | null) =>
  estimateMs == null ? DEFAULT_WINDOW_MS : Math.max(MIN_WINDOW_MS, Math.round(estimateMs * 1.5) + 10 * MINUTE_MS)

const minutes = (ms: number) => Math.max(1, Math.round(ms / MINUTE_MS))

// the notice text, in the leaderboard's copy style: players see maintenance without the scoring work; the dock adds
// the mode's meaning and the window's length
export const NOTICE = {
  planned: 'scheduled maintenance.',
  held: 'running a little long.',
  background: 'submissions are open again.',
  done: 'all done.',
  aborted: 'called off.',
}

const rate = (value: number) => `${value >= 10 ? Math.round(value) : value.toFixed(1)}/s`

// the staff channel's alerts
export const ALERT = {
  began: (run: Run) => `**rollout started:** ${run.rulesetId} (${run.profile}${run.began ? `, ${run.began.carried.length} boards carried` : ''})`,
  failedToBegin: (run: Run, error: string) => `**rollout did not start:** ${run.rulesetId}: ${error}`,
  held: (run: Run, errored: number) => `**rollout held:** ${run.rulesetId} has ${errored} builds with errors. \`lb rescore ${run.rulesetId} --errors\`, `
    + `or go live with them through POST /admin/rulesets/${run.rulesetId}/activate { "allowFailed": true }`,
  overrun: (run: Run, now: number) => `**rollout overrun:** ${run.rulesetId} is ${minutes(now - (run.phases.starting ?? run.startsAt) - run.windowMs)} min past `
    + `its window (${run.phase}, ${run.progress.done}/${run.progress.total}, bottleneck ${run.bottleneck}). \`lb rollout background ${run.rulesetId}\` reopens`,
  reopened: (run: Run, now: number) => `**rollout done:** ${run.rulesetId} is live, players back after ${minutes(now - (run.phases.starting ?? run.startsAt))} min, `
    + `${run.progress.done} builds, peak ${rate(run.peakRate)}`,
  aborted: (run: Run) => `**rollout aborted:** ${run.rulesetId} in ${run.phase}; the live ruleset stays`,
  floor: (boards: number[], run: Run) => `rollout budget at its floor for 10 min on ${boards.length} board${boards.length === 1 ? '' : 's'} `
    + `(${boards.slice(0, 5).join(', ')}), bottleneck ${run.bottleneck}`,
  scorerErrors: (errorRate: number) => `rollout scorer errors at ${(errorRate * 100).toFixed(1)}% of finished builds`,
}
