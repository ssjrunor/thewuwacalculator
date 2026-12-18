/*
  Author: Runor Ewhro
  description: the leaderboard page: navigation, shared state and the routed view.
*/

// /leaderboard: latest activity
// /leaderboard/boards: the top build on every board
// /leaderboard/profiles: every uid with a profile
// /leaderboard/:resonatorId: one board
// /leaderboard/me: the viewer's profile
// /leaderboard/staff: the staff queues
// /leaderboard/p/:slug: an account's profile by its name
// /leaderboard/player/:uid: a player
// /leaderboard/player/build/:buildId: a player with a hidden uid
// /leaderboard/build/:buildId: a build's share address, redirected to the page that opens it
// ?build=<id> opens that build's row

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
// the page's styles load with its code; the header tools' styles are in the app's (pages/leaderboard/chrome.css)
import '@/styles/pages/leaderboard/index.css'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { can } from '@/domain/leaderboard/permissions'
import { ownsPlayer, sessionOf, setOnBoards, useSession, watchMe } from '../viewer/session'
import { useStuckBars } from '../chrome/stuck'
import { ACTIVITY_ROWS, activityFrom, lbq } from '../core/api/queries'
import { usePulse } from '../core/api/pulse'
import { dayKey } from '../core/text'
import { buildPath, LB, playerPath, sameView, viewOf, type View, type Who } from '../core/routes'
import { ScopeCtx, type ScopeCtxValue } from '../core/scope'
import { useGo } from './go'
import { endRun } from '../viewer/boardRun'
import { useMyProfile } from '../viewer/useMyProfile'
import { readyFor } from './ready'
import { ActivityView } from '../activity/ActivityView'
import { BoardsView } from '../boards/BoardsView'
import { BoardView } from '../board/BoardView'
import { ProfilesView } from '../profiles/ProfilesView'
import { preloadDetail } from '../build/BuildRow'
import { markPage } from '@/shared/lib/timingLog'
import { ProfileView } from '../profile/ProfileView'
import { BuildLink } from './BuildLink'
import { PreviewLayer } from '../previews/Preview'
import { KitHoverLayer } from '../previews/KitHover'
import { StatPanelLayer } from '../previews/StatPanel'
import { LookEditorLayer } from '../profile/looks/LookEditorLayer'
import { BuildActionsHost } from '../menus/actions'
import { Nav, type Tab } from './Nav'

// staff pages load their code on first open
const StaffView = lazy(async () => ({ default: (await import('../staff/StaffView')).StaffView }))

// the Activity link's count: today's uploads from the activity strip's quarter hours
const todayOf = (r: { slots: Array<{ at: number; entries: number }> }) => {
  const day = dayKey(Date.now())
  return r.slots.filter((s) => dayKey(s.at) === day).reduce((n, s) => n + s.entries, 0)
}

export function LeaderboardPage() {
  const location = useLocation()
  const view = viewOf(location.pathname)
  const { go, leaving } = useGo()
  useStuckBars()
  // the list entrance runs only when the leaderboard opens, and later pages change without it
  const [landed] = useState(view)
  const [still, setStill] = useState(false)
  if (!still && !sameView(landed, view)) setStill(true)
  // the opened-build code loads after the page has painted, before any row opens
  useEffect(() => {
    markPage('leaderboard page mounted')
    preloadDetail()
  }, [])

  // the viewer comes from the chrome's /me observer, started by the header on every page. each region below reads its
  // own key and renders when it loads: a settled card refetches its reads (viewer/submit noteSettled), a viewer
  // change every key (viewer/session changed), and the pulse the reads with a changed source (core/api/pulse.ts)
  useEffect(() => {
    watchMe()
    // the header polls the signed-in viewer more often while the leaderboard is open
    setOnBoards(true)
    return () => setOnBoards(false)
  }, [])
  // the order of the previous and next buttons is stored until the viewer leaves the boards
  const onBoard = view.page === 'board'
  useEffect(() => onBoard ? endRun : undefined, [onBoard])
  const me = useSession((s) => s.me)
  const session = useSession(sessionOf)
  // one poll for changed versions, which refetches only those reads (core/api/pulse.ts)
  usePulse(view.page === 'board' ? view.resonatorId : null)
  const boards = useQuery(lbq.boards()).data ?? null
  const live = useQuery(lbq.live()).data ?? null
  // secondary reads (a count, the viewer's standings) start once the viewer is loaded, after the rest
  const known = session !== 'unknown'
  // the activity page's own read includes the strip; other pages get it from a one-row read
  const onActivity = view.page === 'activity'
  const todayHere = useQuery({ ...lbq.activity(ACTIVITY_ROWS, activityFrom()), select: todayOf, enabled: false })
  const todayRead = useQuery({ ...lbq.activity(1), select: todayOf, enabled: known && !onActivity })
  // both reads include the same strip, so show the newer response
  const today = (onActivity || todayHere.dataUpdatedAt > todayRead.dataUpdatedAt ? todayHere.data : todayRead.data) ?? null
  // the viewer's standings: every build of every uid they have, read privately
  const mine = useMyProfile(Boolean(me?.uids.length))
  // a /me address with an open build is the owner's own page; for anyone else (a copied address bar) redirect to the
  // build's share address
  const navigate = useNavigate()
  const meBuild = view.page === 'me' ? new URLSearchParams(location.search).get('build') : null
  useEffect(() => {
    if (!meBuild || !known || (me?.uids.length && !mine)) return
    if (mine?.builds.some((b) => b.buildId === meBuild)) return
    navigate(buildPath(meBuild), { replace: true })
  }, [meBuild, known, me, mine, navigate])
  const playerTo = useCallback((who: Who) => ownsPlayer(me, who) ? `${LB}/me` : playerPath(who), [me])
  const warm = useCallback((to: View) => { void readyFor(to) }, [])

  const ctx = useMemo<ScopeCtxValue>(() => ({ me, session, mine, boards, live, go, leaving, playerTo, warm }),
    [me, session, mine, boards, live, go, leaving, playerTo, warm])

  const tab: Tab = view.page === 'activity' ? 'activity' : view.page === 'boards' || view.page === 'board' ? 'boards' : view.page === 'profiles' ? 'profiles' : view.page === 'me' ? 'me'
    : view.page === 'staff' ? 'staff' : null
  const staff = can(me?.account?.roles ?? [], 'reports.review')

  return (
    <ScopeCtx.Provider value={ctx}>
      <div className={`lbs${still ? ' still' : ''}`}>
        <Nav tab={tab} staff={staff} today={today} />
        {view.page === 'activity' ? <ActivityView />
          : view.page === 'boards' ? <BoardsView />
          : view.page === 'profiles' ? <ProfilesView />
          : view.page === 'board' ? <BoardView resonatorId={view.resonatorId} />
          : view.page === 'me' ? <ProfileView who={null} own />
          : view.page === 'staff' ? <Suspense fallback={<div className="empty">loading...</div>}><StaffView /></Suspense>
          : view.page === 'build' ? <BuildLink key={view.buildId} buildId={view.buildId} />
          : <ProfileView key={view.who.slug ?? view.who.uid ?? view.who.buildId} who={view.who}
            own={ownsPlayer(me, view.who)} />}
        <PreviewLayer />
        <KitHoverLayer />
        <StatPanelLayer />
        <LookEditorLayer />
        <BuildActionsHost />
      </div>
    </ScopeCtx.Provider>
  )
}

export default LeaderboardPage
