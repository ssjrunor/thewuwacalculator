/*
  Author: Runor Ewhro
  description: packs and reads action timelines with shared strings and frame deltas.
*/

import type { ActionPlan, ActionTimeline, ActionTimelines, PackedHitControls, PackedTimeline, TimelineEvent } from './types'
import { expandHitControls, packHitControls, visitHitControlRows } from './hitControls.ts'
import { packCast, packedEvents, shareEventChunks, unpackCast } from './timelineStorage.ts'

// where each kind stores its strings, after the frame and kind
const STRING_FIELDS: Record<string, number[]> = { cast: [3], state: [3], status: [3], tick: [3], control: [2], consume: [3, 5],
  hitControl: [3, 6, 7], hitInfliction: [3, 6], infliction: [3, 5], heal: [4, 5], shield: [4], hpCost: [] }

// a timeline in the stored form: frames as gaps, strings as indices into one shared table
export function packTimeline(timeline: ActionTimeline, names: string[], index: Map<string, number>): PackedTimeline {
  const id = (text: string): number => {
    if (!index.has(text)) { index.set(text, names.length); names.push(text) }
    return index.get(text)!
  }
  // the shared string table is updated in place; each stored frame is a delta from the preceding event
  let last = 0
  return { seconds: timeline.seconds, events: timeline.events.map((event) => {
    const packed = (event as unknown[]).map((value, position) =>
      position === 0 ? (value as number) - last : position === 1 || STRING_FIELDS[event[1]]?.includes(position) ? id(value as string) : value as number)
    last = event[0]
    return packed
  }) }
}

// the stored form read back; throws on an index or kind the table does not contain
export function unpackTimeline(packed: PackedTimeline, names: readonly string[], hitControls?: PackedHitControls,
  chunks?: number[][][]): ActionTimeline {
  const name = (index: number): string => {
    const text = names[index]
    if (typeof text !== 'string') throw new Error(`Timeline names no string ${index}`)
    return text
  }
  // restore absolute frames before resolving the event kind and its string-valued tuple fields
  let frame = 0
  const events: TimelineEvent[] = []
  for (const event of chunks ? packedEvents(packed, chunks) : packed.events) {
    frame += event[0]
    const kind = name(event[1])
    if (!(kind in STRING_FIELDS) && !['section', 'swap', 'heal', 'shield'].includes(kind)) throw new Error(`Unknown timeline event ${kind}`)
    if (kind === 'hitControl' && event.length === 5) {
      const cast = name(event[3])
      visitHitControlRows(hitControls, event[4], (row) => {
        const path = name(row[1]), value = name(row[2])
        for (let hit = 3; hit < row.length; hit++) events.push([frame, kind, event[2], cast, row[hit], row[0], path, value])
      })
    } else {
      const fields = kind === 'cast' && event[2] < 0 ? unpackCast(event) : event
      events.push(fields.map((value, position) => position === 0 ? frame : position === 1 ? kind :
        STRING_FIELDS[kind]?.includes(position) ? name(value) : value) as TimelineEvent)
    }
  }
  return { seconds: packed.seconds, events }
}

// the timeline for one context seat and sequence, following a shared key
export function readTimeline(timelines: ActionTimelines | undefined, seat: number, sequence: number): ActionTimeline | null {
  if (!timelines) return null
  // a shared timeline key resolves one reference level, matching the serialized action-plan format
  let run = timelines.runs[`${seat}:${sequence}`]
  if (typeof run === 'string') run = timelines.runs[run]
  return run && typeof run === 'object' ? unpackTimeline(run, timelines.names, timelines.hitControls, timelines.chunks) : null
}

function mapRuns(timelines: ActionTimelines, map: (run: PackedTimeline) => PackedTimeline): ActionTimelines['runs'] {
  return Object.fromEntries(Object.entries(timelines.runs).map(([key, run]) =>
    [key, typeof run === 'string' ? run : map(run)]))
}

// use the same storage format for fresh captures, partial refreshes and migrations
export function compactTimelines(timelines: ActionTimelines): ActionTimelines {
  const { chunks, ...unshared } = timelines
  if (chunks) unshared.runs = mapRuns(timelines, run => ({ ...run, events: [...packedEvents(run, chunks)] }))
  const compact = packHitControls(deduplicateTimelines(unshared))
  const castKind = compact.names.indexOf('cast')
  if (castKind >= 0 && !compact.packedCasts) {
    let packedCasts = false
    compact.runs = mapRuns(compact, run => ({ ...run, events: run.events.map(event => {
      if (event[1] !== castKind) return event
      const packed = packCast(event)
      packedCasts ||= packed !== event
      return packed
    }) }))
    if (packedCasts) compact.packedCasts = true
  }
  return shareEventChunks(compact)
}

// the original packed representation for storage-independent offline hashes
export function expandPackedTimelines(timelines: ActionTimelines): ActionTimelines {
  const { hitControls, chunks, packedCasts, ...original } = timelines
  if (!hitControls && !chunks && !packedCasts) return timelines
  const hitKind = original.names.indexOf('hitControl'), castKind = original.names.indexOf('cast')
  return { ...original, runs: mapRuns(timelines, run => {
    const expanded = chunks ? { ...run, events: [...packedEvents(run, chunks)] } : run
    const controls = hitControls ? expandHitControls(expanded, hitKind, hitControls) : expanded
    return packedCasts ? { ...controls, events: controls.events.map(event =>
      event[1] === castKind && event[2] < 0 ? unpackCast(event) : event) } : controls
  }) }
}

export function actionPlanForHash(plan: ActionPlan): ActionPlan {
  if (!plan.timelines) return plan
  const timelines = expandPackedTimelines(plan.timelines)
  return timelines === plan.timelines ? plan : { ...plan, timelines }
}

// share identical results even when different source builds produced them, resolving against the original table so
// every reference stays one level deep
export function deduplicateTimelines(timelines: ActionTimelines): ActionTimelines {
  const seen = new Map<string, string>()
  const runs: ActionTimelines['runs'] = {}
  for (const [key, stored] of Object.entries(timelines.runs)) {
    const run = typeof stored === 'string' ? timelines.runs[stored] : stored
    if (!run || typeof run !== 'object') throw new Error(`Timeline ${key} has no concrete target`)
    const body = JSON.stringify(run)
    const shared = seen.get(body)
    if (shared !== undefined) runs[key] = shared
    else { seen.set(body, key); runs[key] = run }
  }
  return { ...timelines, runs }
}
