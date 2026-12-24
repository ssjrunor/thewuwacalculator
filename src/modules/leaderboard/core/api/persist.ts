/*
  Author: Runor Ewhro
  description: saves recent leaderboard query results in local storage and restores valid entries.
*/

import type { Query } from '@tanstack/react-query'
import { queryClient } from '@/shared/lib/queryClient'
import { readLocal, writeLocal } from '@/shared/lib/localJson'
import { restoreMe } from '@/application/account/persistMe'

const STORE_KEY = 'lb.answers.v1'
// maximum age of a cached response
const KEEP_MS = 24 * 3600_000
// the number of stored board pages, most recently opened first
const KEEP_BOARDS = 8
// delay between a response and the store write, which groups a burst of responses into one write
const WRITE_AFTER_MS = 1_000

interface Kept { key: readonly unknown[]; data: unknown; at: number }

// the stored response kinds: the page's lists, and a board's first page with its stats
function keptKind(key: readonly unknown[]): 'page' | 'board' | null {
  if (key[0] !== 'lb') return null
  const kind = key[1]
  if (kind === 'boards' || kind === 'live' || kind === 'activity') return 'page'
  if (kind === 'board-stats' || kind === 'board-counts') return 'board'
  if (kind === 'board-sample') {
    // persist unfiltered board samples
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
  const kept = readLocal<Kept[]>(store, [])
  return Array.isArray(kept) ? kept : []
}

// the stored keys and response times of each store, for skipping an unchanged write
const written = new Map<string, string>()
function put(store: string, kept: Kept[]) {
  const sign = kept.map((k) => `${JSON.stringify(k.key)}@${k.at}`).join('|')
  if (written.get(store) === sign) return
  written.set(store, sign)
  // full or blocked storage: the next reload requests everything
  writeLocal(store, kept)
}

function write(): void {
  const now = Date.now()
  const queries = queryClient.getQueryCache().getAll()
    .filter((query: Query) => query.state.status === 'success' && query.state.data !== undefined && keptKind(query.queryKey) != null
      && now - query.state.dataUpdatedAt < KEEP_MS)
  const keep = (query: Query): Kept => ({ key: query.queryKey, data: query.state.data, at: query.state.dataUpdatedAt })
  // defer writes until the leaderboard restores its cache
  if (!restoredLists) return
  // a board's reads count as one board, ordered by its last response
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
let restoredLists = false

function restore(store: string) {
  const now = Date.now()
  for (const kept of read(store)) {
    if (!Array.isArray(kept.key) || keptKind(kept.key) == null || now - kept.at >= KEEP_MS) continue
    // skip a key in the cache, which is newer than any stored response
    if (queryClient.getQueryData(kept.key) !== undefined) continue
    // restore with the stored time, which is past its fresh time, so every query refetches on mount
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

// restore lists and boards before the first render and subscribe to cache changes
export function restoreLb(): void {
  if (restoredLists || typeof window === 'undefined') return
  restoreMe()
  restoredLists = true
  restore(STORE_KEY)
  watch()
}
