/*
  Author: Runor Ewhro
  description: a board's list in pages, each read through its own query key (lbq.board) when the rows near the view
               need it, so a jump can reach any rank. the first page stored from the last visit shows until the board
               responds.
*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { BoardResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbq } from '../core/api/queries'
import { boardQuery as query, PAGE, type Filter } from '../core/boardFilter'
import { fromBoard, type Listed } from '../core/rows'
import { seeRows } from '../core/seen'

// a list's key: the board and the filters its offset pages apply (an Energy Regen range lists through ErList)
const listKey = (rid: string, f: Filter) => JSON.stringify([rid, f.team, f.weapon, f.region, f.sequence])

// the board's loaded pages for one filter set. a new revision (gen: the first page refetched after an invalidation or
// the minute refetch) marks the pages stale, shown until new copies load; a page requested under an older revision is
// stored as stale and refetched
interface Pages { key: string; gen: number; total: number | null; pages: Map<number, Listed[]>; stale: Map<number, Listed[]>; asked: Map<number, number> }
const fresh = (key: string): Pages => ({ key, gen: 0, total: null, pages: new Map(), stale: new Map(), asked: new Map() })

// seed a new list with the cached first page (stored from the last visit or fetched earlier) as stale rows
function withKept(pages: Pages, rid: string, filter: Filter): Pages {
  const kept = queryClient.getQueryData(lbq.board(query(rid, filter, 0)).queryKey)
  if (kept) {
    pages.stale.set(0, kept.rows.map((row) => fromBoard(rid, kept.total, row)))
    pages.total = kept.total
  }
  return pages
}

// `range` is the first and last places in view (1 for the first row), whose pages a new revision refetches
export function useBoardPages(rid: string, filter: Filter, range: RefObject<[number, number]>) {
  const [error, setError] = useState<unknown>(null)
  const [ver, setVer] = useState(0)
  const key = listKey(rid, filter)
  // show the first page stored from the last visit until the board responds
  const [d, setPages] = useState(() => withKept(fresh(key), rid, filter))
  const data = useRef(d)
  useLayoutEffect(() => { data.current = d }, [d])
  // the next board starts with its own saved filters
  const [seat, setSeat] = useState(rid)
  if (seat !== rid) {
    setSeat(rid)
    setError(null)
    setPages(withKept(fresh(listKey(rid, filter)), rid, filter))
  }
  // the first page for these filters, refetched each minute in view; each new response increments the revision
  const rev = useQuery(lbq.board(query(rid, filter, 0))).dataUpdatedAt

  // load the pages of rows first to last that are neither loaded nor requested
  const need = useCallback((first: number, last: number) => {
    const d = data.current
    for (let pg = Math.max(0, Math.floor(first / PAGE)); pg <= Math.floor(Math.max(first, last) / PAGE); pg++) {
      if (d.pages.has(pg) || d.asked.get(pg) === d.gen || (d.total != null && pg * PAGE >= d.total && pg > 0)) continue
      const gen = d.gen
      d.asked.set(pg, gen)
      queryClient.fetchQuery(lbq.board(query(rid, filter, pg * PAGE))).then((value: BoardResponse) => {
        if (data.current !== d) return
        const rows = value.rows.map((row) => fromBoard(rid, value.total, row))
        if (d.asked.get(pg) === gen) d.asked.delete(pg)
        if (gen === d.gen) { d.pages.set(pg, rows); d.stale.delete(pg); d.total = value.total } else d.stale.set(pg, rows)
        seeRows(rows)
        setError(null)
        setPages(d)
        setVer((v) => v + 1)
      }, (e: unknown) => { if (data.current === d) { if (d.asked.get(pg) === gen) d.asked.delete(pg); setError(e); setPages(d); setVer((v) => v + 1) } })
    }
  }, [rid, filter])

  // new filters reset the list; a new revision refetches the pages in view while the old rows stay visible
  const seen = useRef({ key, rev })
  useEffect(() => {
    const was = seen.current
    seen.current = { key, rev }
    const d = data.current
    if (d.key !== key) {
      data.current = withKept(fresh(key), rid, filter)
      // without loaded pages, show the last filters' rows until need fetches the first page
      if (data.current.total != null) setPages(data.current)
    }
    else if (was.key === key && was.rev !== rev) { for (const [pg, rows] of d.pages) d.stale.set(pg, rows); d.pages.clear(); d.gen++ }
    setVer((v) => v + 1)
    const [a, b] = range.current
    need(0, 0)
    if (data.current.total != null) need(a - 1, b - 1)
    // rid and filter change with need, and filter with key
  }, [key, rev, need, rid, filter])

  const rowAt = useCallback((i: number): Listed | null => {
    const pg = Math.floor(i / PAGE)
    return (d.pages.get(pg) ?? d.stale.get(pg))?.[i % PAGE] ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver names a page landing.
  }, [ver, d])
  const loaded = useMemo(() => {
    const out: Listed[] = []
    for (const pg of [...new Set([...d.pages.keys(), ...d.stale.keys()])].sort((a, b) => a - b)) out.push(...(d.pages.get(pg) ?? d.stale.get(pg) ?? []))
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver names a page landing.
  }, [ver, d])
  const n = d.total ?? 0

  return { key, d, ver, error, need, rowAt, loaded, n }
}
