/*
  Author: Runor Ewhro
  description: the app's status in the page: what the server accepts now, the notice to show, and whether its storage
               is failing. the status is polled each minute and after a refused or failed request.
*/

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ServiceMode, ServiceNotice, ServiceStatus } from '@/domain/app/api'
import { queryClient } from '@/shared/lib/queryClient'
import { setServiceWatch } from './client'
import { appKeys, appq } from './queries'
import { invalidateServerReads } from './reads'

// how the page shows the state: announced work, work in progress, work past its expected end, an incident, or storage
// failing with no notice yet
export type ServicePhase = 'upcoming' | 'working' | 'late' | 'incident' | 'trouble'

export interface ServiceView {
  mode: ServiceMode
  phase: ServicePhase | null
  notice: ServiceNotice | null
}

// the view of a state at `now`. announced work starts by the clock, between two polls
export function viewService(status: ServiceStatus | undefined, trouble: boolean, now: number): ServiceView {
  const next = status?.upcoming ?? null
  const notice = status?.notice ?? (next && next.startsAt <= now ? next : null)
  if (notice) {
    const phase = notice.kind === 'incident' ? 'incident' : notice.endsAt != null && notice.endsAt <= now ? 'late' : 'working'
    return { mode: notice.mode, phase, notice }
  }
  if (trouble) return { mode: 'open', phase: 'trouble', notice: null }
  return { mode: 'open', phase: next ? 'upcoming' : null, notice: next }
}

let trouble = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

// every response reports whether the server's storage worked, and whether the server refused it by its mode
setServiceWatch((outcome) => {
  if (outcome === 'maintenance') { void queryClient.invalidateQueries({ queryKey: appKeys.status() }); return }
  const failing = outcome === 'unavailable'
  if (failing === trouble) return
  trouble = failing
  if (failing) void queryClient.invalidateQueries({ queryKey: appKeys.status() })
  for (const listener of listeners) listener()
})

// how often the clock is compared with a notice's start and end
const TICK_MS = 15_000
// how long after its end a notice keeps the clock running
const RECENT_MS = 20 * 60_000

// the state now, with the time it was compared at and the last notice that ended
export function useService(): ServiceView & { now: number; ended: ServiceNotice | null } {
  const status = useQuery(appq.status()).data
  const failing = useSyncExternalStore(subscribe, () => trouble, () => false)
  const [now, setNow] = useState(() => Date.now())
  const ended = status?.past[0] ?? null
  // a notice that just ended is shown for a while, so the clock keeps running until it is old
  const timed = Boolean(status?.notice ?? status?.upcoming) || (ended?.resolvedAt != null && now - ended.resolvedAt < RECENT_MS)
  useEffect(() => {
    if (!timed) return
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(timer)
  }, [timed])
  return { ...viewService(status, failing, now), now, ended }
}

// refetches the server's reads when a closed server opens
export function useReopen(mode: ServiceMode) {
  const was = useRef(mode)
  useEffect(() => {
    if (was.current === 'closed' && mode !== 'closed') void invalidateServerReads()
    was.current = mode
  }, [mode])
}
