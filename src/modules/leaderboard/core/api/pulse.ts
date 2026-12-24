/*
  Author: Runor Ewhro
  description: checks for leaderboard updates and invalidates queries when their source versions change.
*/

import { useEffect, useLayoutEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PulseResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { boardKeys, invalidateLb, lbKeys, lbq } from './queries'

// the board in view, read by the pulse at each request
let inView: string | null = null
const boardInView = () => inView

// invalidate activity, pins, profiles and builds when their sources change and refresh the private profile on rank
// changes
const ACROSS = (['activity', 'feed', 'player', 'profiles', 'build', 'cell'] as const).map(lbKeys.every)

// maximum delay before a full refresh after a ruleset change
export const LIVE_SPREAD_MS = 15_000
let liveTimer: ReturnType<typeof setTimeout> | null = null

// refetches every read once, at a random point inside LIVE_SPREAD_MS
export function liveChanged(random = Math.random): void {
  if (liveTimer != null) return
  liveTimer = setTimeout(() => {
    liveTimer = null
    void invalidateLb()
  }, Math.floor(random() * LIVE_SPREAD_MS))
}

function moved(was: PulseResponse, now: PulseResponse, rid: string | null) {
  if (was.live !== now.live) { liveChanged(); return }
  const keys: Array<readonly unknown[]> = []
  const boards = was.boards !== now.boards
  const board = Boolean(rid && now.board != null && was.board !== now.board)
  const people = was.people !== now.people
  if (boards) {
    keys.push(lbKeys.boards())
    // another board changed: refetch its reads when it is next opened
    for (const queryKey of boardKeys()) void queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
  }
  // refresh the active board when its data or player profiles change
  if (rid && (board || people)) keys.push(...boardKeys(rid))
  if (boards || board || people || was.activity !== now.activity) keys.push(...ACROSS)
  if (boards || board) keys.push(lbKeys.myProfile())
  void Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
}

// polls what changed while the leaderboard is open; `rid` is the board in view
export function usePulse(rid: string | null) {
  // initialize versions before the first polling subscription
  useLayoutEffect(() => { inView = rid }, [rid])
  const data = useQuery(lbq.pulse(boardInView)).data
  const last = useRef<(PulseResponse & { asked: string | null }) | null>(null)
  useEffect(() => {
    if (!data || last.current === data) return
    const was = last.current
    last.current = data
    // compare versions from the same board
    if (was) moved(was.asked === data.asked ? was : { ...was, board: data.board }, data, data.asked)
  }, [data])
}
