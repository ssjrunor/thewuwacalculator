/*
  Author: Runor Ewhro
  description: paces heavy background work per thread. boards in one isolate share its thread (every board in local
               dev, and any a deployed runtime colocates), so their heavy steps (entry rebuilds, backfills, packing,
               pruning) run one at a time and wait while the API worker in the same isolate serves a request. each is
               followed by an idle stretch sized by the duty, the share of the thread heavy work may take: half by
               default, more during a rollout window (leaderboard/shared/governor.ts). a step's size in rows follows its measured
               length (StepSizer); store.ts bounds each step in rows, and this file bounds their length and spacing.
*/

// the least time between two heavy steps of one isolate at the default duty, whatever the last one took
export const HEAVY_GAP_MS = 250
// the share of the thread heavy steps take when no duty is given
const DEFAULT_DUTY = 0.5
// retry delay for a board that found a request in progress
const BUSY_RETRY_MS = 500

const thread = { requests: 0, heavy: false, freeAt: 0 }

// a request the API worker is serving: heavy steps in this isolate wait until none is
export async function serving<T>(work: () => Promise<T>): Promise<T> {
  thread.requests += 1
  try {
    return await work()
  } finally {
    thread.requests -= 1
  }
}

// how long until this isolate may run a heavy step: 0 for now
export function heavyWait(now: number): number {
  if (thread.heavy || thread.requests > 0) return BUSY_RETRY_MS
  return Math.max(0, thread.freeAt - now)
}

// the idle stretch after a step of `ms` at `duty`: idle time is (1 - duty) / duty of the step, at least the gap
function idleAfter(ms: number, duty = DEFAULT_DUTY): number {
  const share = Math.min(0.95, Math.max(0.05, duty))
  const ratio = (1 - share) / share
  return Math.round(Math.max(HEAVY_GAP_MS * ratio, ms * ratio))
}

// workerd's clock does not advance during synchronous work, so the length of `work` is read after a timer lets the
// clock catch up. returns its result and its length in ms
export async function measured<T>(work: () => T): Promise<{ result: T; ms: number }> {
  const started = Date.now()
  let result!: T
  try {
    result = work()
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { result, ms: Math.max(0, Date.now() - started) }
}

// runs one heavy step on this isolate's turn (heavyWait is 0) and returns its length in ms, or null without running
// it otherwise; the thread then stays free of heavy work for the idle stretch of `duty` (idleAfter)
export async function heavyStep(now: number, step: () => void, duty = DEFAULT_DUTY): Promise<number | null> {
  if (heavyWait(now) > 0) return null
  thread.heavy = true
  const started = Date.now()
  try {
    step()
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 0))
    const ended = Date.now()
    thread.freeAt = ended + idleAfter(ended - started, duty)
    thread.heavy = false
  }
  return Math.max(0, Date.now() - started)
}

// what /healthz reports: requests being served, whether a heavy step runs, and how long until the next may
export function paceState(now: number) {
  return { requests: thread.requests, heavy: thread.heavy, heavyWaitMs: heavyWait(now) }
}

// tests: reset the thread state
export function resetPace(): void {
  thread.requests = 0
  thread.heavy = false
  thread.freeAt = 0
}

// the most a step size changes per step, which limits the effect of one slow step (a cold cache, a busy machine)
const SIZE_STEP = 2

// each kind of step's size in rows, moved toward the size whose length is the target: a step that took half the
// target doubles, one that took twice the target halves. sizes start at the kind's own default and stay between a
// tenth and ten times it
export class StepSizer {
  private readonly sizes = new Map<string, number>()

  rows(kind: string, initial: number): number {
    return this.sizes.get(kind) ?? initial
  }

  // a step of `kind` with `rows` rows took `ms`; a step under 1 ms leaves the size unchanged
  measured(kind: string, initial: number, rows: number, ms: number, targetMs: number): void {
    if (rows <= 0 || ms < 1) return
    const factor = Math.min(SIZE_STEP, Math.max(1 / SIZE_STEP, targetMs / ms))
    const next = Math.round(rows * factor)
    this.sizes.set(kind, Math.min(initial * 10, Math.max(Math.ceil(initial / 10), next)))
  }
}
