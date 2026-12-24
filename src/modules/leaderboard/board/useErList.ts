/*
  Author: Runor Ewhro
  description: a board's builds in an Energy Regen range, read from the server a page at a time: the first page when
               the range or other filters change, then one per Load more.
*/

import { useCallback, useEffect, useMemo } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { BoardResponse } from '@/domain/leaderboard/api'
import { lbq } from '../core/api/queries'
import type { Filter } from '../core/boardFilter'
import { fromBoard, type Listed } from '../core/rows'
import { seeRows } from '../core/seen'

// an Energy Regen range's builds: `next` is the next page's cursor (undefined before the first, null at the board's
// end), `searched` the board rank reached by the reads
export interface ErList { key: string; rows: Listed[]; total: number | null; next: string | null | undefined; searched: number; loading: boolean
  error: unknown }

// the list built from the pages read so far; with no pages, the list before its first page
export function erListOf(key: string, rid: string, pages: readonly BoardResponse[] | undefined, loading: boolean, error: unknown): ErList {
  const last = pages?.at(-1)
  return {
    key, loading, error,
    rows: (pages ?? []).flatMap((page) => page.rows.map((row) => fromBoard(rid, page.total, row))),
    total: last ? last.total : null,
    next: last ? last.next ?? null : undefined,
    // a page without a reach uses the earlier page's
    searched: (pages ?? []).reduce((reached, page) => page.searched ?? reached, 0),
  }
}

// `erKey` names the range and the filters under it; null while no range is set
export function useErList(rid: string, filter: Filter, erKey: string | null) {
  const query = useInfiniteQuery({ ...lbq.boardEr(rid, filter), enabled: erKey != null })
  const { fetchNextPage, isFetchingNextPage } = query
  const pages = erKey == null ? undefined : query.data?.pages
  const erLoaded = useMemo(() => erKey == null ? null : erListOf(erKey, rid, pages, query.isFetching, query.error),
    [erKey, rid, pages, query.isFetching, query.error])
  // add the names of listed players to the finder (seeRows)
  useEffect(() => { if (erLoaded?.rows.length) seeRows(erLoaded.rows) }, [erLoaded?.rows])
  // the next page of the list shown; a request while another is in flight is dropped
  const erMore = useCallback((from: ErList) => {
    if (from.loading || isFetchingNextPage || from.next == null) return
    void fetchNextPage()
  }, [fetchNextPage, isFetchingNextPage])
  return { erLoaded, erMore }
}
