/*
  Author: Runor Ewhro
  description: checks the scorer's stored rotations in R2 (leaderboard/scorer/session.ts bucketRotations): one round trip per
               lookup, gzipped copies preferred over plain ones, and writes finished by settleWrites.
*/

import { describe, expect, it } from 'vitest'
import { bucketRotations, settleWrites } from '../src/leaderboard/scorer/session.ts'
import { gzipText } from '../src/platform/shared/codec.ts'

// an in-memory bucket whose writes wait for a release, counting the calls made before the first await resolves
function fakeBucket() {
  const objects = new Map<string, Uint8Array | string>()
  const held: Array<() => void> = []
  const calls: string[] = []
  const body = (value: Uint8Array | string) => ({
    arrayBuffer: async () => typeof value === 'string' ? new TextEncoder().encode(value).buffer : value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength),
    text: async () => typeof value === 'string' ? value : new TextDecoder().decode(value),
  })
  const bucket = {
    get: async (key: string) => { calls.push(`get ${key}`); const value = objects.get(key); return value == null ? null : body(value) },
    head: async (key: string) => { calls.push(`head ${key}`); return objects.has(key) ? {} : null },
    put: (key: string, value: ArrayBuffer | Uint8Array) => new Promise<void>((resolve) => {
      calls.push(`put ${key}`)
      held.push(() => { objects.set(key, value instanceof Uint8Array ? value : new Uint8Array(value)); resolve() })
    }),
  }
  return { bucket: bucket as unknown as R2Bucket, objects, held, calls }
}

describe('stored rotations', () => {
  it('reads the gzipped and plain copies in parallel, preferring the gzipped one', async () => {
    const { bucket, objects, calls } = fakeBucket()
    const store = bucketRotations(bucket)
    expect(await store.get('a')).toBeNull()
    expect(calls).toEqual(['get rotation-store/a.json.gz', 'head rotation-store/a.json'])
    objects.set('rotation-store/b.json', '{"plain":1}')
    expect(await store.get('b')).toBe('{"plain":1}')
    objects.set('rotation-store/b.json.gz', new Uint8Array(await gzipText('{"packed":1}')))
    expect(await store.get('b')).toBe('{"packed":1}')
  })

  it('returns from a write immediately and finishes it in settleWrites', async () => {
    const { bucket, objects, held } = fakeBucket()
    const store = bucketRotations(bucket)
    await store.put('c', '{"c":1}')
    expect(objects.has('rotation-store/c.json.gz')).toBe(false)
    let settled = false
    const settling = settleWrites().then(() => { settled = true })
    while (!held.length) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    held.forEach((release) => release())
    await settling
    expect(await store.get('c')).toBe('{"c":1}')
  })
})
