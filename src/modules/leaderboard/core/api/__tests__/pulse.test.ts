/*
  Author: Runor Ewhro
  description: checks that a new live ruleset refetches every read once, after a random wait inside LIVE_SPREAD_MS.
*/

import { afterEach, describe, expect, it, vi } from 'vitest'

const { invalidateLb } = vi.hoisted(() => ({ invalidateLb: vi.fn(async () => undefined) }))
vi.mock('../queries', () => ({ invalidateLb, boardKeys: () => [], lbKeys: { every: () => [] }, lbq: {} }))

const { LIVE_SPREAD_MS, liveChanged } = await import('../pulse')

afterEach(() => {
  vi.useRealTimers()
  invalidateLb.mockClear()
})

describe('liveChanged', () => {
  it('waits its random share of the spread, and refetches once for changes inside it', () => {
    vi.useFakeTimers()
    liveChanged(() => 0.5)
    liveChanged(() => 0)
    vi.advanceTimersByTime(LIVE_SPREAD_MS / 2 - 1)
    expect(invalidateLb).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(invalidateLb).toHaveBeenCalledTimes(1)
    // a later change waits again
    liveChanged(() => 0.1)
    vi.advanceTimersByTime(LIVE_SPREAD_MS)
    expect(invalidateLb).toHaveBeenCalledTimes(2)
  })
})
