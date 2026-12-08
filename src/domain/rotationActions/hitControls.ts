/*
  Author: Runor Ewhro
  description: lossless storage for consecutive hit-control observations of the same cast: shared row blocks, expanded
               back to per-hit controls on read.
*/

import type { ActionTimelines, PackedHitControls, PackedTimeline } from './types'

// calls `visit` with each row of a shared block: [owner, path, value, ...hit ordinals]; throws on a missing block or
// row
export function visitHitControlRows(table: PackedHitControls | undefined, index: number, visit: (row: number[]) => void): void {
  const block = table?.blocks[index]
  if (!Array.isArray(block) || !block.length) throw new Error(`Missing hit control block ${index}`)
  for (const rowIndex of block) {
    const row = table?.rows[rowIndex]
    if (!Array.isArray(row) || row.length < 4) throw new Error(`Missing hit control row ${rowIndex}`)
    visit(row)
  }
}

// the run with each packed hitControl event (a block index) expanded to one event per hit, the first keeping the
// frame delta and the rest at 0
export function expandHitControls(run: PackedTimeline, kind: number, table: PackedHitControls): PackedTimeline {
  const events: number[][] = []
  for (const event of run.events) {
    if (event[1] !== kind || event.length !== 5) {
      events.push(event)
      continue
    }
    let delta = event[0]
    visitHitControlRows(table, event[4], (row) => {
      for (let hit = 3; hit < row.length; hit++) {
        events.push([delta, kind, event[2], event[3], row[hit], row[0], row[1], row[2]])
        delta = 0
      }
    })
  }
  return { ...run, events }
}

// the index of `value` in `table`, appended when new
function intern(table: number[][], indices: Map<string, number>, value: number[]): number {
  const key = value.join(',')
  const existing = indices.get(key)
  if (existing !== undefined) return existing
  indices.set(key, table.length)
  table.push(value)
  return table.length - 1
}

// packs consecutive same-frame hitControl events of one cast into a shared block of rows, one row per control with
// the hit ordinals it applies to; rows and blocks are interned across every run. timelines without per-hit controls
// are returned as they are
export function packHitControls(timelines: ActionTimelines): ActionTimelines {
  const { names, runs, hitControls } = timelines
  const kind = names.indexOf('hitControl')
  if (kind < 0 || !Object.values(runs).some(run => typeof run !== 'string' &&
    run.events.some(event => event[1] === kind && event.length === 8))) return timelines

  const table: PackedHitControls = { blocks: [], rows: [] }
  const rowIndices = new Map<string, number>(), blockIndices = new Map<string, number>()
  const packedRuns: ActionTimelines['runs'] = {}
  for (const [key, run] of Object.entries(runs)) {
    if (typeof run === 'string') {
      packedRuns[key] = run
      continue
    }
    const source = hitControls ? expandHitControls(run, kind, hitControls).events : run.events
    const events: number[][] = []
    let index = 0
    while (index < source.length) {
      const first = source[index++]
      if (first[1] !== kind) {
        events.push(first)
        continue
      }
      const block: number[] = []
      let event = first
      let row = [event[5], event[6], event[7], event[4]]
      while (index < source.length) {
        event = source[index]
        if (event[0] !== 0 || event[1] !== kind || event[2] !== first[2] || event[3] !== first[3]) break
        if (row[0] === event[5] && row[1] === event[6] && row[2] === event[7]) row.push(event[4])
        else {
          block.push(intern(table.rows, rowIndices, row))
          row = [event[5], event[6], event[7], event[4]]
        }
        index++
      }
      block.push(intern(table.rows, rowIndices, row))
      events.push([first[0], kind, first[2], first[3], intern(table.blocks, blockIndices, block)])
    }
    packedRuns[key] = { ...run, events }
  }
  return { ...timelines, runs: packedRuns, hitControls: table }
}
