/*
  Author: Runor Ewhro
  description: compact storage for timeline events: casts pack optional fields into the seat's sign, and repeated
               event runs are shared as chunks.
*/

import type { ActionTimelines, PackedTimeline } from './types'

const NULL_SHARE = 1
const PREFIX_HITS = 2
const CAST_VARIANTS = NULL_SHARE | PREFIX_HITS
// bound the work of expanding an implicit array. longer selections can stay explicit
const MAX_IMPLICIT_HITS = 255
const isImplicitCount = (count: number) => Number.isInteger(count) && count >= 0 && count <= MAX_IMPLICIT_HITS
const castFlags = (seat: number) => (-seat - 1) % CAST_VARIANTS + 1
const castSeat = (seat: number) => Math.floor((-seat - 1) / CAST_VARIANTS)

// in a compact cast the negative seat also encodes which optional fields were removed.
// the original tuple shape matters to replay, including an explicit empty hit selection
export function packCast(event: number[]): number[] {
  const hits: unknown = event[6]
  const prefix = Array.isArray(hits) && hits.length === event[4] && hits.length <= MAX_IMPLICIT_HITS &&
    hits.every((hit, index) => hit === index)
  const flags = (event[5] === null ? NULL_SHARE : 0) | (prefix ? PREFIX_HITS : 0)
  if (event[2] < 0 || !flags) return event
  const packed = event.slice(0, 5)
  packed[2] = -(event[2] * CAST_VARIANTS + flags)
  if (!(flags & NULL_SHARE)) packed.push(event[5])
  if (!prefix && event.length > 6) packed.push(event[6])
  for (let index = 7; index < event.length; index++) packed.push(event[index])
  return packed
}

// restores a packed cast to its full tuple: the seat, a null share and the implicit 0..n-1 hit list
export function unpackCast(event: number[]): number[] {
  if (event[2] >= 0) return event
  const flags = castFlags(event[2])
  const restored: unknown[] = event.slice(0, 5)
  restored[2] = castSeat(event[2])
  let next = 5
  restored.push(flags & NULL_SHARE ? null : event[next++])
  if (flags & PREFIX_HITS) {
    const count = event[4]
    if (!isImplicitCount(count)) throw new Error('Invalid implicit cast hit count')
    restored.push(Array.from({ length: count }, (_, index) => index))
  }
  for (; next < event.length; next++) restored.push(event[next])
  return restored as number[]
}

// validate the stored layout without materializing hit indices for every run in a plan
export function validCast(event: number[], packed: boolean, validSeat: (seat: number) => boolean): boolean {
  let omitted = 0
  if (event[2] < 0) {
    const flags = castFlags(event[2])
    if (!packed || !Number.isInteger(event[2]) || !validSeat(castSeat(event[2])) ||
      (flags & PREFIX_HITS) !== 0 && !isImplicitCount(event[4])) return false
    omitted = Number(Boolean(flags & NULL_SHARE)) + Number(Boolean(flags & PREFIX_HITS))
  }
  if (event.length + omitted < 10) return true
  const offsets: unknown = event[7 - omitted], activeSeats: unknown = event[9 - omitted]
  return Array.isArray(offsets) && Array.isArray(activeSeats) && offsets.length === activeSeats.length &&
    activeSeats.every(seat => seat === null || validSeat(seat))
}

// a one-number event tuple refers to a shared block. blocks contain ordinary frame deltas, so they can be placed at
// different times without recoding them
export function* packedEvents(run: PackedTimeline, chunks?: number[][][]): Generator<number[]> {
  for (const event of run.events) {
    if (event.length !== 1) yield event
    else {
      const chunk = chunks?.[event[0]]
      if (!chunk) throw new Error(`Missing timeline block ${event[0]}`)
      yield* chunk
    }
  }
}

// events per shared chunk
const EVENTS_PER_CHUNK = 8


// shares fixed-size event chunks that repeat across runs, replacing each with a one-number reference to the chunk
// table when the reference saves more bytes than the shared copy costs
export function shareEventChunks(timelines: ActionTimelines): ActionTimelines {
  const seen = new Map<string, { events: number[][]; uses: number; index?: number }>()
  const runs = Object.entries(timelines.runs).map(([key, run]) => {
    const chunks = []
    if (typeof run !== 'string') for (let start = 0; start < run.events.length; start += EVENTS_PER_CHUNK) {
      const events = run.events.slice(start, start + EVENTS_PER_CHUNK)
      const identity = JSON.stringify(events)
      let chunk = seen.get(identity)
      if (!chunk) { chunk = { events, uses: 0 }; seen.set(identity, chunk) }
      chunk.uses++
      chunks.push(chunk)
    }
    return { key, run, chunks }
  })
  const shared: number[][][] = []
  for (const [identity, chunk] of seen) {
    // count the reference in every run and the shared copy in the dictionary
    const referenceBytes = String(shared.length).length + 3
    if (chunk.uses * (identity.length - 1 - referenceBytes) <= identity.length + 1) continue
    chunk.index = shared.length
    shared.push(chunk.events)
  }
  if (!shared.length) return timelines
  return { ...timelines, chunks: shared, runs: Object.fromEntries(runs.map(({ key, run, chunks }) =>
    [key, typeof run === 'string' ? run : { ...run, events: chunks.flatMap(chunk =>
      chunk.index === undefined ? chunk.events : [[chunk.index]]) }])) }
}
