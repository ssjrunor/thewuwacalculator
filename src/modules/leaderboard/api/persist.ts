/*
  Author: Runor Ewhro
  description: persists the leaderboard's last responses across reloads. a
               reload paints this browser's last data (the signed-in viewer, the
               boards, the activity list, the first page of each opened board) at
               once while every query refetches, as for any response past its
               fresh time. stored in localStorage for a day, and only small
               public reads and the viewer's own /me are stored.
*/

import type { Query } from '@tanstack/react-query'
import { queryClient } from '@/shared/lib/queryClient'

const STORE_KEY = 'lb.answers.v1'
// the viewer's /me alone, which the header on every page of the app restores without the leaderboard's lists
const ME_KEY = 'lb.me.v1'
// maximum age of a stored response; older ones are dropped and the page waits for a new one
const KEEP_MS = 24 * 3600_000
// board pages kept: the boards opened most recently
const KEEP_BOARDS = 8
// delay between a response and the store write, which writes a burst of responses once
const WRITE_AFTER_MS = 1_000

interface Kept { key: readonly unknown[]; data: unknown; at: number }

// the stored response kinds: the viewer, the page's lists, and a board's first page with its stats
function keptKind(key: readonly unknown[]): 'me' | 'page' | 'board' | null {
  if (key[0] !== 'lb') return null
  const kind = key[1]
  if (kind === 'me') return 'me'
  if (kind === 'boards' || kind === 'live' || kind === 'activity') return 'page'
  if (kind === 'board-stats' || kind === 'board-counts') return 'board'
  if (kind === 'board-sample') {
    // the whole board's sample only; a filtered one is quick to read again
    const query = key[3] as { team?: string; weapon?: string; region?: string; sequence?: number } | undefined
    return query && !query.team && !query.weapon && !query.region && query.sequence == null ? 'board' : null
  }
  if (kind === 'board') {
    const query = key[3] as { offset?: number; team?: string; weapon?: string; region?: string; sequence?: number } | undefined
    return query && !query.offset && !query.team && !query.weapon && !query.region && query.sequence == null ? 'board' : null
  }
  return null
}

function read(store: string): Kept[] {
  try {
    const raw = localStorage.getItem(store)
    const kept = raw ? JSON.parse(raw) as Kept[] : []
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// what each store last held (its keys and answer times), so a store whose answers did not change is not serialized or
// written again
const written = new Map<string, string>()
function put(store: string, kept: Kept[]) {
  const sign = kept.map((k) => `${JSON.stringify(k.key)}@${k.at}`).join('|')
  if (written.get(store) === sign) return
  written.set(store, sign)
  try {
    localStorage.setItem(store, JSON.stringify(kept))
  } catch {
    // full or blocked storage: the next reload asks for everything, as it would without this
  }
}

function write(): void {
  const now = Date.now()
  const queries = queryClient.getQueryCache().getAll()
    .filter((query: Query) => query.state.status === 'success' && query.state.data !== undefined && keptKind(query.queryKey) != null
      && now - query.state.dataUpdatedAt < KEEP_MS)
  const keep = (query: Query): Kept => ({ key: query.queryKey, data: query.state.data, at: query.state.dataUpdatedAt })
  put(ME_KEY, queries.filter((query) => keptKind(query.queryKey) === 'me').map(keep))
  // the lists persist once the leaderboard has restored its own, so a visit elsewhere never overwrites them
  if (!restoredLists) return
  // a board's reads count as one board, kept by when it was last answered
  const boards = new Map<string, number>()
  for (const query of queries) {
    if (keptKind(query.queryKey) !== 'board') continue
    const id = String(query.queryKey[2])
    boards.set(id, Math.max(boards.get(id) ?? 0, query.state.dataUpdatedAt))
  }
  const recent = new Set([...boards].sort((a, b) => b[1] - a[1]).slice(0, KEEP_BOARDS).map(([id]) => id))
  put(STORE_KEY, queries.filter((query) => keptKind(query.queryKey) === 'page'
    || (keptKind(query.queryKey) === 'board' && recent.has(String(query.queryKey[2])))).map(keep))
}

let timer: ReturnType<typeof setTimeout> | null = null
const schedule = () => {
  if (timer == null) timer = setTimeout(() => { timer = null; write() }, WRITE_AFTER_MS)
}

let watching = false
let restoredMe = false
let restoredLists = false

function restore(store: string) {
  const now = Date.now()
  for (const kept of read(store)) {
    if (!Array.isArray(kept.key) || keptKind(kept.key) == null || now - kept.at >= KEEP_MS) continue
    // a response already in the cache is newer than any stored one
    if (queryClient.getQueryData(kept.key) !== undefined) continue
    // restore with the stored time, which puts it past its fresh time so every query refetches on mount
    queryClient.setQueryData(kept.key, kept.data, { updatedAt: kept.at })
  }
}

function watch() {
  if (watching) return
  watching = true
  queryClient.getQueryCache().subscribe((event) => {
    if ((event.type === 'updated' && event.action.type === 'success') || event.type === 'removed') {
      if (keptKind(event.query.queryKey) != null) schedule()
    }
  })
  window.addEventListener('pagehide', () => { if (timer != null) { clearTimeout(timer); timer = null; write() } })
}

// restores the stored /me (once, before the header first renders) and starts persisting it
export function restoreMe(): void {
  if (restoredMe || typeof window === 'undefined') return
  restoredMe = true
  restore(ME_KEY)
  // a lists store with a viewer entry: the viewer's entry moves to its own store once
  if (!localStorage.getItem(ME_KEY)) for (const kept of read(STORE_KEY)) if (keptKind(kept.key) === 'me' && queryClient.getQueryData(kept.key) === undefined) {
    queryClient.setQueryData(kept.key, kept.data, { updatedAt: kept.at })
  }
  watch()
}

// restores the leaderboard's stored lists and boards (once, before it first renders) and starts persisting them
export function restoreLb(): void {
  if (restoredLists || typeof window === 'undefined') return
  restoreMe()
  restoredLists = true
  restore(STORE_KEY)
  watch()
}
