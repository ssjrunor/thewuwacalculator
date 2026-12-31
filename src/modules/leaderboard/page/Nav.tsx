/*
  Author: Runor Ewhro
  description: renders leaderboard navigation, search and pinned items.
*/

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Activity, CircleUserRound, IdCard, LayoutGrid, Pin, ShieldCheck } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { FeedResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { lbKeys, lbq } from '../core/api/queries'
import { grp, plural } from '../core/text'
import { readies } from './ready'
import { TROUBLE_WORD, troubleOf } from '../viewer/sanctions'
import { usePins } from '../viewer/pins'
import { useScope } from '../core/scope'
import { LB } from '../core/routes'
import { Finder } from './Finder'
import { playerUploads, uploadsByPin, PinnedList } from './PinnedList'
import { appq } from '@/application/server/queries'

export type Tab = 'activity' | 'boards' | 'profiles' | 'me' | 'staff' | null

export function Nav({ tab, staff, today }: { tab: Tab; staff: boolean; today: number | null }) {
  const ctx = useScope()
  const pins = usePins()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const account = ctx.me?.account?.id ?? null
  // refresh unread pinned uploads by account each minute while visible
  const feed = useQuery({ ...lbq.feed(account ?? ''), enabled: Boolean(account) }).data ?? null
  // a running mute, suspension or ban shows a warning on the You channel
  const sanctions = useQuery({ ...appq.sanctions(), enabled: Boolean(account), staleTime: 5 * 60_000 }).data?.sanctions
  const trouble = troubleOf(ctx.me, sanctions)
  // staff see failed and stuck card reads on their channel without opening the queue
  const reads = useQuery({ ...lbq.staffReads(), enabled: staff }).data?.counts
  const failedReads = (reads?.read_failed ?? 0) + (reads?.stuck ?? 0)
  const setFeed = (next: FeedResponse) => { if (account) queryClient.setQueryData(lbKeys.feed(account), next) }

  const uploads = useMemo(() => uploadsByPin(feed), [feed])
  const fresh = feed ? pins.players.filter((p) => playerUploads(uploads.players, p)?.fresh).length : 0

  // closing the list marks the feed read
  const close = () => {
    setOpen(false)
    if (feed && fresh) { lbApi.feedSeen().catch(() => undefined); setFeed({ ...feed, seenAt: Date.now(), fresh: 0 }) }
  }
  useEffect(() => {
    if (!open) return
    // a press in a pin's context menu, which is portalled outside the list, leaves the list open
    const down = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node) && !(event.target as Element).closest?.('[role="menu"]')) close() }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('pointerdown', down); window.removeEventListener('keydown', key) }
  })

  const mine = ctx.mine?.builds.length ?? 0
  const ch = (key: Exclude<Tab, null>, path: string, icon: ReactNode, label: string, sub: string, bad = false) => (
    <button className={`ch${tab === key ? ' on' : ''}${bad ? ' bad' : ''}`} onClick={() => ctx.go(path)} {...readies(path)} aria-current={tab === key ? 'page' : undefined}>
      <span className="k-well">{icon}</span><span className="ch-t"><b>{label}</b><small>{sub}</small></span>
    </button>
  )
  return (
    <nav className="chb" aria-label="Leaderboard">
      {ch('activity', LB, <Activity size={14} strokeWidth={2.2} />, 'Activity', today == null ? 'Latest' : `${grp(today)} today`)}
      {ch('boards', `${LB}/boards`, <LayoutGrid size={14} strokeWidth={2.2} />, 'Boards', ctx.boards ? plural(ctx.boards.boards.length, 'board') : 'Every board')}
      {ch('profiles', `${LB}/profiles`, <IdCard size={14} strokeWidth={2.2} />, 'Profiles',
        ctx.boards?.profiles != null ? plural(ctx.boards.profiles, 'profile') : 'Every profile')}
      {ch('me', trouble ? `${LB}/me/account?s=status` : `${LB}/me`, <CircleUserRound size={14} strokeWidth={2.2} />, 'You',
        trouble ? TROUBLE_WORD[trouble] : ctx.session === 'unknown' ? 'Profile' : ctx.me?.uids.length ? plural(mine, 'build') : 'Sign in', Boolean(trouble))}
      {staff ? ch('staff', `${LB}/staff`, <ShieldCheck size={14} strokeWidth={2.2} />, 'Staff',
        failedReads ? plural(failedReads, 'failed read') : 'Queues', failedReads > 0) : null}
      <span className="sp" />
      <Finder />
      <div className="pinw" ref={box}>
        <button className={`ch pinch${open ? ' open' : ''}`} aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
          <span className="k-well"><Pin size={14} strokeWidth={2.2} />{fresh ? <em className="bdg">{fresh}</em> : null}</span>
          <span className="ch-t"><b>Pinned</b><small>{pins.players.length + pins.boards.length
            ? `${plural(pins.players.length, 'player')}, ${plural(pins.boards.length, 'board')}` : 'Nothing yet'}</small></span>
        </button>
        {open ? <PinnedList feed={feed} onClose={close} /> : null}
      </div>
    </nav>
  )
}
