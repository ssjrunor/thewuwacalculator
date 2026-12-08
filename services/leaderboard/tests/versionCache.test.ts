/*
  Author: Runor Ewhro
  description: checks the public-read version cache: asked every time when off, reused for its seconds otherwise, and
               the setting parsed.
*/

import { describe, expect, it, vi } from 'vitest'
import { cachedVersion, versionSeconds } from '../src/lib/cache.ts'

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext

describe('cachedVersion', () => {
  it('reads the source every time when off', async () => {
    let n = 0
    const ask = async () => ++n
    await cachedVersion(ctx, 'off', 0, ask)
    expect(await cachedVersion(ctx, 'off', 0, ask)).toBe('2')
  })

  it('reuses a version for its seconds, then reads the source again', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      let n = 0
      const ask = async () => ++n
      expect(await cachedVersion(ctx, 'on', 5, ask)).toBe('1')
      vi.setSystemTime(1_004_900)
      expect(await cachedVersion(ctx, 'on', 5, ask)).toBe('1')
      vi.setSystemTime(1_005_000)
      expect(await cachedVersion(ctx, 'on', 5, ask)).toBe('2')
      expect(await cachedVersion(ctx, 'other', 5, ask)).toBe('3')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the setting', () => {
    expect(versionSeconds({})).toBe(0)
    expect(versionSeconds({ VERSION_CACHE_S: 'x' })).toBe(0)
    expect(versionSeconds({ VERSION_CACHE_S: '5' })).toBe(5)
    expect(versionSeconds({ VERSION_CACHE_S: '600' })).toBe(60)
  })
})
