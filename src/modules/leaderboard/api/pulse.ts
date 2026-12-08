/*
  Author: Runor Ewhro
  description: the page's one live read. each minute in view (and on focus) it asks the service what changed
               (GET /pulse) and refetches only the reads whose source moved: the boards index, the uploads, the board
               in view, or everything for a new ruleset. a read nobody shows is only marked stale, and refetches when
               it is next shown.
*/

import { useEffect, useLayoutEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PulseResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { boardKeys, invalidateLb, lbKeys, lbq } from './queries'

// the board in view, read by the pulse when it asks
let inView: string | null = null
const boardInView = () => inView

function moved(was: PulseResponse, now: PulseResponse, rid: string | null) {
  if (was.live !== now.live) { void invalidateLb(); return }
  const work: Array<Promise<unknown>> = []
  if (was.boards !== now.boards) {
    work.push(queryClient.invalidateQueries({ queryKey: lbKeys.boards() }))
    // another board changed: its reads load fresh when it is next opened
    for (const queryKey of boardKeys()) work.push(queryClient.invalidateQueries({ queryKey, refetchType: 'none' }))
  }
  if (rid && now.board != null && was.board !== now.board) {
    for (const queryKey of boardKeys(rid)) work.push(queryClient.invalidateQueries({ queryKey }))
  }
  if (was.activity !== now.activity) {
    work.push(queryClient.invalidateQueries({ queryKey: ['lb', 'activity'] }))
    // the pinned feed is uploads too
    work.push(queryClient.invalidateQueries({ queryKey: ['lb', 'feed'] }))
  }
  void Promise.all(work)
}

// polls what changed while the leaderboard is open; `rid` is the board in view
export function usePulse(rid: string | null) {
  // before the pulse first asks (its observer subscribes in a later effect)
  useLayoutEffect(() => { inView = rid }, [rid])
  const data = useQuery(lbq.pulse(boardInView)).data
  const last = useRef<(PulseResponse & { asked: string | null }) | null>(null)
  useEffect(() => {
    if (!data || last.current === data) return
    const was = last.current
    last.current = data
    // a board's version compares only with an earlier answer for the same board
    if (was) moved(was.asked === data.asked ? was : { ...was, board: data.board }, data, data.asked)
  }, [data])
}
