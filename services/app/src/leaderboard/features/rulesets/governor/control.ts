/*
  Author: Runor Ewhro
  description: the rollout governor's control law: each board's budget grows while nothing it can measure is saturated
               and halves when something is (additive increase in multiples, multiplicative decrease), so a rollout
               runs as fast as its slowest part allows. it also reports the part that limits the speed.
*/

// a board is saturated when the scorer reports it overloaded or failing, its thread is busy past DUTY_LIMIT, its
//   stalest job nears the stall window (STALL_SHARE of STALL_MS), or its D1 batches fail or slow down
// the scorer limits the speed when every busy board waits on it: jobs ageing past SCORER_SHARE of the stall window
//   with the boards' threads mostly idle. budgets then stay unchanged, because a larger budget adds only queued work
// scorer errors above SCORER_ERROR_RATE of finished jobs halve every board
// a budget grows only on a board that uses at least half of it, so an idle board's budget stays at its level

import { type BoardBudget, type BoardReport } from '../../../shared/governor.ts'

export type Profile = 'window' | 'background'

interface ProfileLimits {
  // open bulk jobs per board: the first budget, and its bounds
  start: number
  floor: number
  ceiling: number
  stepMs: number
  duty: number
  groupWaitMs: number | null
  // D1 batches per outbox pass: the first, and its bounds
  outbox: { start: number; floor: number; ceiling: number }
}

// window: a rollout with the service closed, limited only by saturation; background: a small rollout beside open
// boards
export const PROFILES: Record<Profile, ProfileLimits> = {
  window: { start: 1_000, floor: 100, ceiling: 20_000, stepMs: 200, duty: 0.9, groupWaitMs: 1_000, outbox: { start: 40, floor: 5, ceiling: 80 } },
  background: { start: 150, floor: 50, ceiling: 300, stepMs: 25, duty: 0.25, groupWaitMs: null, outbox: { start: 10, floor: 2, ceiling: 20 } },
}

const GROW = 1.5
const DUTY_LIMIT = 0.85
const STALL_SHARE = 0.5
const SCORER_SHARE = 0.25
const D1_SLOW_MS = 1_500
const SCORER_ERROR_RATE = 0.02
// the fewest scorer errors in a tick that halve the budgets, so one error at low volume leaves them unchanged
const SCORER_ERRORS_MIN = 3
// the slice a budget admits per alarm: a quarter of its open jobs, within these bounds
const SLICE_MIN = 50
const SLICE_MAX = 2_000

export interface BoardControl {
  openJobs: number
  outboxRounds: number
  // when the budget reached its floor while saturated, and why it last halved
  floorSince: number | null
  reason: string | null
}

// one board's input to a tick: its latest report since the last tick (none when it did not report), its finished jobs
// since then, and what the scorer reported of it
export interface BoardInput {
  control: BoardControl
  report: BoardReport | null
  doneDelta: number
  overloaded: number
  failed: number
}

export interface Decision {
  controls: Map<number, BoardControl>
  bottleneck: string
  errorRate: number
}

export const firstControl = (profile: Profile): BoardControl =>
  ({ openJobs: PROFILES[profile].start, outboxRounds: PROFILES[profile].outbox.start, floorSince: null, reason: null })

const dutyOf = (report: BoardReport) => Math.min(1, report.busyMs / Math.max(1, report.spanMs))
const d1MsOf = (report: BoardReport) => report.d1Batches ? report.d1Ms / report.d1Batches : 0

// why a board is saturated, or none
export function saturation(input: BoardInput, stallMs: number): string[] {
  const reasons: string[] = []
  if (input.overloaded > 0) reasons.push('overloaded')
  if (input.failed > 0) reasons.push('unreachable')
  const report = input.report
  if (!report) return reasons
  if (dutyOf(report) > DUTY_LIMIT) reasons.push('busy')
  if (report.oldestMs > stallMs * STALL_SHARE) reasons.push('stalling')
  if (report.d1Errors > 0 || d1MsOf(report) > D1_SLOW_MS) reasons.push('d1')
  return reasons
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// a moved control, clamped to the profile's bounds, which can change between ticks
function bounded(control: BoardControl, limits: ProfileLimits): BoardControl {
  return { ...control, openJobs: clamp(control.openJobs, limits.floor, limits.ceiling),
    outboxRounds: clamp(control.outboxRounds, limits.outbox.floor, limits.outbox.ceiling) }
}

// one tick of the law over every board
export function decide(profile: Profile, boards: Map<number, BoardInput>, scorerErrors: number, stallMs: number, now: number): Decision {
  const limits = PROFILES[profile]
  const finished = [...boards.values()].reduce((sum, input) => sum + input.doneDelta, 0)
  const errorRate = scorerErrors / Math.max(1, finished + scorerErrors)
  const scorerFailing = scorerErrors >= SCORER_ERRORS_MIN && errorRate > SCORER_ERROR_RATE
  const busy = [...boards.values()].filter((input) => input.report && input.report.open > 0)
  const scorerBound = busy.length > 0 && busy.every((input) => dutyOf(input.report!) < 0.5 && input.report!.oldestMs > stallMs * SCORER_SHARE)
  const controls = new Map<number, BoardControl>()
  const named: Array<{ name: string; rank: number; duty: number }> = []
  for (const [resonator, input] of boards) {
    const reasons = saturation(input, stallMs)
    if (scorerFailing) reasons.push('scorer errors')
    let control = bounded(input.control, limits)
    if (reasons.length) {
      const openJobs = Math.max(limits.floor, Math.floor(control.openJobs / 2))
      const outboxRounds = reasons.includes('d1') ? Math.max(limits.outbox.floor, Math.floor(control.outboxRounds / 2)) : control.outboxRounds
      control = { openJobs, outboxRounds, reason: reasons.join(', '),
        floorSince: openJobs === limits.floor ? control.floorSince ?? now : null }
      const duty = input.report ? dutyOf(input.report) : 0
      if (reasons.includes('d1')) named.push({ name: 'd1', rank: 0, duty })
      else if (reasons.some((reason) => reason === 'overloaded' || reason === 'busy' || reason === 'unreachable')) {
        named.push({ name: `board ${resonator}`, rank: 1, duty })
      } else if (reasons.includes('stalling')) named.push({ name: 'scorer', rank: 2, duty })
    } else if (input.report && !scorerBound) {
      const using = input.report.open >= control.openJobs / 2
      const outboxBacklog = input.report.outbox > 0
      control = { ...control, reason: null, floorSince: null,
        openJobs: using ? Math.min(limits.ceiling, Math.ceil(control.openJobs * GROW)) : control.openJobs,
        outboxRounds: outboxBacklog ? Math.min(limits.outbox.ceiling, Math.ceil(control.outboxRounds * GROW)) : control.outboxRounds }
    } else if (input.report) {
      control = { ...control, reason: null, floorSince: null }
    }
    controls.set(resonator, control)
  }
  named.sort((a, b) => a.rank - b.rank || b.duty - a.duty)
  const bottleneck = scorerFailing ? 'scorer errors' : named[0]?.name ?? (scorerBound ? 'scorer' : 'none')
  return { controls, bottleneck, errorRate }
}

// a board's budget from its control: paused admits nothing, and the slice follows the open jobs
export function budgetOf(profile: Profile, control: BoardControl, paused: boolean): BoardBudget {
  const limits = PROFILES[profile]
  const openJobs = paused ? 0 : control.openJobs
  return { openJobs, slice: paused ? 0 : clamp(Math.round(openJobs / 4), SLICE_MIN, SLICE_MAX), groupWaitMs: limits.groupWaitMs,
    stepMs: limits.stepMs, duty: limits.duty, outboxRounds: control.outboxRounds, governed: true }
}
