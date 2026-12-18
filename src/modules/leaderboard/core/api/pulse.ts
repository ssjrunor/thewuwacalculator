/*
  Author: Runor Ewhro
  description: polls the versions behind the page's reads (GET /pulse) each minute in view and on focus, and refetches
               the reads with a changed version; hidden reads are marked stale. reads send the versions they were
               requested under (queries.ts setReadVersions), which skips older edge copies.
*/

import { useEffect, useLayoutEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PulseResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { boardKeys, invalidateLb, lbKeys, lbq } from './queries'

// the board in view, read by the pulse at each request
let inView: string | null = null
const boardInView = () => inView

// the reads that depend on all boards, uploads and people: the uploads list and pinned feed (ranks, scoring, names),
// profiles and the profiles index (standings), and builds (scores, ranks, scoring, owner). the viewer's own profile
// is uncached, so it is refetched only when a board's standings changed
const ACROSS = (['activity', 'feed', 'player', 'profiles', 'build', 'cell'] as const).map(lbKeys.every)

function moved(was: PulseResponse, now: PulseResponse, rid: string | null) {
  if (was.live !== now.live) { void invalidateLb(); return }
  const keys: Array<readonly unknown[]> = []
  const boards = was.boards !== now.boards
  const board = Boolean(rid && now.board != null && was.board !== now.board)
  const people = was.people !== now.people
  if (boards) {
    keys.push(lbKeys.boards())
    // another board changed: refetch its reads when it is next opened
    for (const queryKey of boardKeys()) void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
  }
  // the board in view: its own version, or the version of the names and looks on its rows
  if (rid && (board || people)) keys.push(...boardKeys(rid))
  if (boards || board || people || was.activity !== now.activity) keys.push(...ACROSS)
  if (boards || board) keys.push(lbKeys.myProfile())
  void Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
}

// polls what changed while the leaderboard is open; `rid` is the board in view
export function usePulse(rid: string | null) {
  // before the pulse's first request, whose observer subscribes in a later effect
  useLayoutEffect(() => { inView = rid }, [rid])
  const data = useQuery(lbq.pulse(boardInView)).data
  const last = useRef<(PulseResponse & { asked: string | null }) | null>(null)
  useEffect(() => {
    if (!data || last.current === data) return
    const was = last.current
    last.current = data
    // compare a board's version only with an earlier response for the same board
    if (was) moved(was.asked === data.asked ? was : { ...was, board: data.board }, data, data.asked)
  }, [data])
}
