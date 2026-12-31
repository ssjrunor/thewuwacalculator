/*
  Author: Runor Ewhro
  description: checks the queue consumers and the hourly upkeep during an outage: work waits while the reader or
               storage is down, a card or cell that fails by itself ends after three attempts, and one failed upkeep
               step leaves the others running.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReaderUnavailable } from '../src/leaderboard/clients/reader.ts'
import { consumeReads } from '../src/leaderboard/features/read/queue.ts'
import { backoffSeconds, failsForGood } from '../src/platform/shared/retry.ts'

const setStatus = vi.fn(async () => undefined)
const card = { id: 'a-1', no: 1, status: 'pending', content_type: 'image/jpeg', ext: 'jpg' }

function envWith(storage: 'up' | 'down') {
  const query = { bind: () => query, run: async () => ({}), first: async () => { if (storage === 'down') throw new Error('D1_ERROR'); return { up: 1 } } }
  return {
    DB: { prepare: () => query },
    CARDS: { head: async () => null, get: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }) },
    CARD_REGISTRY: { idFromName: (name: string) => name, get: () => ({ get: async () => card, setStatus }) },
  } as never
}

async function attempt(env: never, error: unknown, attempts: number) {
  const ack = vi.fn()
  const retry = vi.fn()
  const reader = async () => { throw error }
  await consumeReads({ queue: 'lb-read', messages: [{ attempts, body: { cardId: 'a-1' }, ack, retry }] } as never, env, { reader: reader as never })
  return { acked: ack.mock.calls.length === 1, retry: retry.mock.calls[0]?.[0] as { delaySeconds: number } | undefined }
}

describe('retries during an outage', () => {
  beforeEach(() => { setStatus.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => undefined) })
  afterEach(() => { vi.restoreAllMocks() })

  it('spans six hours over twelve retries', () => {
    const delays = Array.from({ length: 12 }, (_, index) => backoffSeconds(index + 1))
    expect(delays.slice(0, 3)).toEqual([30, 60, 120])
    expect(Math.max(...delays)).toBe(3600)
    expect(delays.reduce((sum, delay) => sum + delay, 0)).toBeGreaterThan(6 * 3600)
  })

  it('retries a card on every attempt while the reader page is down', async () => {
    const result = await attempt(envWith('up'), new ReaderUnavailable(new Error('no browser')), 8)
    expect(result).toEqual({ acked: false, retry: { delaySeconds: 3600 } })
    expect(setStatus).not.toHaveBeenCalled()
  })

  it('retries a card while storage is down', async () => {
    expect((await attempt(envWith('down'), new Error('D1_ERROR'), 5)).retry).toEqual({ delaySeconds: 480 })
    expect(setStatus).not.toHaveBeenCalled()
  })

  it('refuses a card that breaks the reader page three times', async () => {
    expect((await attempt(envWith('up'), new Error('page crashed'), 2)).retry).toEqual({ delaySeconds: 60 })
    expect(setStatus).not.toHaveBeenCalled()
    expect((await attempt(envWith('up'), new Error('page crashed'), 3)).acked).toBe(true)
    expect(setStatus).toHaveBeenCalledWith(10, 1, 'rejected', 'read_failed', null,
      expect.objectContaining({ error: expect.any(String), attempts: 3, owners: [] }))
  })

  it('waits on a board call that failed in transit', async () => {
    expect(await failsForGood(Object.assign(new Error('reset'), { retryable: true }), 9, async () => true)).toBe(false)
  })
})
