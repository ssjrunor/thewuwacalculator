/*
  Author: Runor Ewhro
  description: the leaderboard page: the page navigation over the routed view.

  routes: /leaderboard                        latest activity, the main page
          /leaderboard/boards                 the top build on every board
          /leaderboard/profiles               every uid with a profile, to browse
          /leaderboard/:resonatorId           one board
          /leaderboard/me                     the viewer's profile
          /leaderboard/staff                  the staff queues (tab shown to moderators and admins)
          /leaderboard/player/:uid            a player
          /leaderboard/player/build/:buildId  a player with a hidden uid
          ?build=<id> opens that build's row.
*/

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
// the page's own styles load with its code; the header's leaderboard tools stay in the app's (leaderboard-chrome.css)
import '@/styles/pages/leaderboard-scope.css'
import '@/styles/pages/leaderboard-angel.css'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { can } from '@/domain/leaderboard/permissions'
import { notify, ownsUid, sessionOf, setOnBoards, useLbChrome, watchMe } from '../chrome/chrome'
import { ACTIVITY_ROWS, activityFrom, invalidateLb, lbq } from '../api/queries'
import { usePulse } from '../api/pulse'
import { boardFace, initialOf, resName } from '../model/format'
import { playerPath, type Who } from '../model/players'
import { sameView, viewOf } from '../model/view'
import { ScopeCtx, type ScopeCtxValue } from '../state/ctx'
import { useGo } from '../state/useGo'
import { endRun } from '../model/boardRun'
import { boardPath, dayKey, LB, plural } from '../model/listed'
import { seenPlayers } from '../model/seen'
import { ActivityView } from './ActivityView'
import { BoardsView } from './BoardsView'
import { BoardView } from './BoardView'
import { ProfilesView } from './ProfilesView'
import { preloadDetail } from '../components/build/BuildRow'
import { markPage } from '@/shared/lib/timingLog'
import { ProfileView } from './ProfileView'
import { StaffView } from './StaffView'
import { PreviewLayer } from '../components/Preview'
import { KitHoverLayer } from '../components/build/KitHover'
import { StatPanelLayer } from '../components/build/StatPanel'
import { LookEditorLayer } from '../components/account/LookEditorLayer'
import { Nav, type Tab } from '../components/Nav'

// the Activity channel's count: today's uploads from the activity strip's quarter hours
const todayOf = (r: { slots: Array<{ at: number; entries: number }> }) => {
  const day = dayKey(Date.now())
  return r.slots.filter((s) => dayKey(s.at) === day).reduce((n, s) => n + s.entries, 0)
}

function Finder({ ctx }: { ctx: ScopeCtxValue }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const t = event.target as HTMLElement
      if (event.key === '/' && !t.closest('input, textarea, select, [contenteditable]')) { event.preventDefault(); input.current?.focus() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const term = q.trim().toLowerCase()
  const digits = term.replace(/\s/g, '')
  const boards = term ? (ctx.boards?.boards ?? []).filter((b) => resName(b.resonatorId).toLowerCase().includes(term)).slice(0, 4) : []
  const players = term ? [...seenPlayers.values()].filter((p) => (p.name ?? '').toLowerCase().includes(term) || (p.uid ?? '').includes(digits)).slice(0, 5) : []
  const uid = /^\d{9}$/.test(digits) && !players.some((p) => p.uid === digits) ? digits : null
  const pick = (path: string) => { setQ(''); setOpen(false); input.current?.blur(); ctx.go(path) }
  const first = boards[0] ? boardPath(boards[0].resonatorId) : players[0] ? playerPath(players[0]) : uid ? `${LB}/player/${uid}` : null
  return (
    <div className="gfind">
      <label className="fld"><Search size={12} strokeWidth={2.4} />
        <input ref={input} value={q} placeholder="find a board, a seen player or a full UID" autoComplete="off" aria-label="find a board, a seen player or a full UID"
          onChange={(event) => { setQ(event.target.value); setOpen(true) }} onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={(event) => { if (event.key === 'Enter' && first) pick(first); if (event.key === 'Escape') { setOpen(false); event.currentTarget.blur() } }} />
        <kbd>/</kbd>
      </label>
      <div className={`gres${open && term ? ' on' : ''}`}>
        {boards.length ? <><h6>Boards</h6>{boards.map((b, i) => (
          <button key={b.resonatorId} className={i === 0 ? 'hl' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(boardPath(b.resonatorId))}>
            <img src={boardFace(b.resonatorId)} alt="" />{resName(b.resonatorId)}<small>{plural(b.total, 'build')}</small>
          </button>))}</> : null}
        {players.length ? <><h6>Players</h6>{players.map((p, i) => (
          <button key={p.uid ?? p.buildId} className={!boards.length && i === 0 ? 'hl' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(playerPath(p))}>
            <span className="mono">{initialOf(p.name)}</span>{p.name ?? 'Unnamed'}{p.uid ? <small>UID {p.uid}</small> : null}
          </button>))}</> : null}
        {uid ? <><h6>UID</h6><button className={boards.length + players.length ? '' : 'hl'} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(`${LB}/player/${uid}`)}>
          <span className="mono">#</span>Open player {uid}</button></> : null}
        {term && !boards.length && !players.length && !uid ? <div className="none">nothing matches "{q.trim()}"</div> : null}
      </div>
    </div>
  )
}

export function LeaderboardPage() {
  const location = useLocation()
  const view = viewOf(location.pathname)
  const { go, leaving } = useGo()
  // a list deals its rows in when the leaderboard opens. from then on pages change over whole
  const [landed] = useState(view)
  const [still, setStill] = useState(false)
  if (!still && !sameView(landed, view)) setStill(true)
  // the opened-build code loads after the page has painted, before any row opens
  useEffect(() => {
    markPage('leaderboard page mounted')
    preloadDetail()
  }, [])

  // the viewer comes from the chrome's single /me observer (started by the header on every page); each region below
  // reads its own key and renders when it loads, independent of the others. a settled card refetches what it changes
  // (chrome noteSettled), a viewer change every key (changed below), and lists others write refetch when the pulse
  // says their source moved (api/pulse.ts)
  useEffect(() => {
    watchMe()
    // the header looks at the signed-in viewer more often while the leaderboard is open
    setOnBoards(true)
    return () => setOnBoards(false)
  }, [])
  // the previous and next buttons' order lasts until the viewer leaves the boards
  const onBoard = view.page === 'board'
  useEffect(() => onBoard ? endRun : undefined, [onBoard])
  const me = useLbChrome((s) => s.me)
  const session = useLbChrome(sessionOf)
  // one poll asks what changed and refetches only those reads (api/pulse.ts)
  usePulse(view.page === 'board' ? view.resonatorId : null)
  const boards = useQuery(lbq.boards()).data ?? null
  const live = useQuery(lbq.live()).data ?? null
  // additive reads (a count, the viewer's standings) start once the viewer is known, after the rest
  const known = session !== 'unknown'
  // the activity page's own read already has the strip; elsewhere a one-row read brings it
  const onActivity = view.page === 'activity'
  const todayHere = useQuery({ ...lbq.activity(ACTIVITY_ROWS, activityFrom()), select: todayOf, enabled: false }).data ?? null
  const todayRead = useQuery({ ...lbq.activity(1), select: todayOf, enabled: known && !onActivity }).data ?? null
  const today = onActivity ? todayHere : todayRead
  // the viewer's standings: every build of every uid of theirs, read privately
  const mineRead = useQuery({ ...lbq.myProfile(), enabled: Boolean(me?.uids.length) }).data ?? null
  // a disabled query still returns cached data, so viewers with no uid get no standings
  const mine = me?.uids.length ? mineRead : null
  const toast = notify

  const playerTo = useCallback((who: Who) => ownsUid(me, who.uid) ? `${LB}/me` : playerPath(who), [me])
  const changed = useCallback((message?: string) => {
    void invalidateLb()
    if (message) notify(message)
  }, [])

  const ctx = useMemo<ScopeCtxValue>(() => ({ me, session, mine, boards, live, go, leaving, playerTo, changed, toast }),
    [me, session, mine, boards, live, go, leaving, playerTo, changed, toast])

  const tab: Tab = view.page === 'activity' ? 'activity' : view.page === 'boards' || view.page === 'board' ? 'boards' : view.page === 'profiles' ? 'profiles' : view.page === 'me' ? 'me'
    : view.page === 'staff' ? 'staff' : null
  const staff = can(me?.account?.roles ?? [], 'reports.review')

  return (
    <ScopeCtx.Provider value={ctx}>
      <div className={`lbs${still ? ' still' : ''}`}>
        <Nav ctx={ctx} tab={tab} staff={staff} today={today} finder={<Finder ctx={ctx} />} />
        {view.page === 'activity' ? <ActivityView />
          : view.page === 'boards' ? <BoardsView />
          : view.page === 'profiles' ? <ProfilesView />
          : view.page === 'board' ? <BoardView resonatorId={view.resonatorId} />
          : view.page === 'me' ? <ProfileView who={null} own />
          : view.page === 'staff' ? <StaffView />
          : <ProfileView key={view.who.uid ?? view.who.buildId} who={view.who} own={ownsUid(me, view.who.uid)} />}
        <PreviewLayer />
        <KitHoverLayer />
        <StatPanelLayer />
        <LookEditorLayer />
      </div>
    </ScopeCtx.Provider>
  )
}

export default LeaderboardPage
