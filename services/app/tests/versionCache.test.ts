/*
  Author: Runor Ewhro
  description: checks the version cache of public reads: reading the source every time when off, reuse for its
               seconds, parsing the setting, and uncached fresh reads.
*/

import { describe, expect, it, vi } from 'vitest'
import { cachedVersion, clockJson, publicJson, versionSeconds } from '../src/platform/http/cache.ts'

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

describe('a fresh read', () => {
  // the edge cache, as a map from address to body
  const stored = new Map<string, string>()
  const edge = {
    match: async (request: Request) => stored.has(request.url) ? new Response(stored.get(request.url)) : undefined,
    put: async (request: Request, response: Response) => { stored.set(request.url, await response.text()) },
  }

  it('responds uncached every time, where the same read without it is cached', async () => {
    vi.stubGlobal('caches', { default: edge })
    try {
      let n = 0
      const produce = async () => ({ n: ++n })
      const at = (query: string) => ({ url: new URL(`https://lb.test/boards/1108${query}`), ctx, version: async () => 'v1' })
      await (await publicJson(at(''), 60, produce)).text()
      expect(await (await publicJson(at(''), 60, produce)).json()).toEqual({ n: 1 })
      const before = stored.size
      expect(await (await publicJson(at('?fresh=1'), 60, produce)).json()).toEqual({ n: 2 })
      expect(await (await publicJson(at('?fresh=1'), 60, produce)).json()).toEqual({ n: 3 })
      const clocked = await clockJson(at('?fresh=1'), 15_000, 30, produce)
      expect(await clocked.json()).toEqual({ n: 4 })
      expect(clocked.headers.get('cache-control')).toBe('private, no-store')
      expect(stored.size).toBe(before)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
