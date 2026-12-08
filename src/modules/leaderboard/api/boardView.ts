/*
  Author: Runor Ewhro
  description: a board's opening reads asked together. its first page, stats, counts and whole-board sample are each
               their own query (each refetches on its own, a filter changes some of them), but when two or more are
               asked in the same moment (a board opening, a step to the next one, the pulse saying it changed) they
               share one GET /boards/:id/view, which the service answers from one call on the board's object.
*/

import type { BoardCountsResponse, BoardResponse, BoardSampleResponse, BoardStatsResponse, BoardViewResponse } from '@/domain/leaderboard/api'
import { lbApi } from './client'

interface Parts { page: BoardResponse; stats: BoardStatsResponse; counts: BoardCountsResponse; sample: BoardSampleResponse }
type Part = keyof Parts

interface Ask<P extends Part = Part> { alone: () => Promise<Parts[P]>; done: (value: Parts[P]) => void; fail: (error: unknown) => void }
interface Gathering { limit: number; asks: Map<Part, Ask[]> }

// a board's requests gathered until the current task's microtasks end
const gathering = new Map<string, Gathering>()

function send(rid: string, g: Gathering) {
  gathering.delete(rid)
  const parts = [...g.asks.keys()]
  if (parts.length === 1) {
    // one read alone goes to its own address
    const asks = g.asks.get(parts[0])!
    asks[0].alone().then((value) => asks.forEach((a) => a.done(value)), (error: unknown) => asks.forEach((a) => a.fail(error)))
    return
  }
  lbApi.boardView(rid, g.limit).then((view: BoardViewResponse) => {
    for (const [part, asks] of g.asks) for (const a of asks) a.done(view[part])
  }, (error: unknown) => { for (const asks of g.asks.values()) for (const a of asks) a.fail(error) })
}

// requests one part of a board's opening read; `alone` is its own address, used when nothing else is asked with it
export function boardPart<P extends Part>(rid: string, part: P, limit: number, alone: () => Promise<Parts[P]>): Promise<Parts[P]> {
  let g = gathering.get(rid)
  if (!g || g.limit !== limit) {
    if (g) send(rid, g)
    g = { limit, asks: new Map() }
    gathering.set(rid, g)
    const held = g
    queueMicrotask(() => { if (gathering.get(rid) === held) send(rid, held) })
  }
  return new Promise<Parts[P]>((done, fail) => {
    const asks = g.asks.get(part) ?? []
    asks.push({ alone, done, fail } as unknown as Ask)
    g.asks.set(part, asks)
  })
}
