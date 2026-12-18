/*
  Author: Runor Ewhro
  description: a board's builds in an Energy Regen range, read from the server a page at a time: the first page when
               the range or other filters change, then one per Load more.
*/

import { useCallback, useEffect, useRef, useState } from 'react'
import type { BoardResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbq } from '../core/api/queries'
import { erQuery, type Filter } from '../core/boardFilter'
import { fromBoard, type Listed } from '../core/rows'
import { seeRows } from '../core/seen'

// an Energy Regen range's builds: `next` is the next page's cursor (undefined before the first, null at the board's
// end), `searched` the board rank reached by the reads
export interface ErList { key: string; rows: Listed[]; total: number | null; next: string | null | undefined; searched: number; loading: boolean
  error: unknown }
const erStart = (key: string): ErList => ({ key, rows: [], total: null, next: undefined, searched: 0, loading: false, error: null })

// `erKey` names the range and the filters under it; null while no range is set
export function useErList(rid: string, filter: Filter, erKey: string | null) {
  // the Energy Regen range's list: its first page when the range or other filters change, then one page per request
  const [erList, setErList] = useState<ErList | null>(null)
  const erMore = useCallback((from: ErList) => {
    if (from.loading || from.next === null) return
    setErList({ ...from, loading: true, error: null })
    // a response is added only to the list and cursor it was requested for
    const same = (cur: ErList | null): cur is ErList => cur?.key === from.key && cur.next === from.next && cur.rows.length === from.rows.length
    queryClient.fetchQuery(lbq.board(erQuery(rid, filter, from.next))).then((value: BoardResponse) => {
      const rows = value.rows.map((row) => fromBoard(rid, value.total, row))
      seeRows(rows)
      setErList((cur) => !same(cur) ? cur : { ...cur, rows: [...cur.rows, ...rows], total: value.total, next: value.next ?? null,
        searched: value.searched ?? cur.searched, loading: false })
    }, (e: unknown) => setErList((cur) => !same(cur) ? cur : { ...cur, loading: false, error: e }))
  }, [rid, filter])
  const erMoreRef = useRef(erMore)
  erMoreRef.current = erMore
  useEffect(() => {
    if (!erKey) { setErList(null); return }
    const start = erStart(erKey)
    setErList(start)
    erMoreRef.current(start)
  }, [erKey])
  const erLoaded = erList?.key === erKey ? erList : null
  return { erLoaded, erMore }
}
