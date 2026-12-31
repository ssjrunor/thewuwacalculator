/*
  Author: Runor Ewhro
  description: loads the selected leaderboard view and provides shared navigation and account state.
*/

// open the requested row when a leaderboard URL includes ?build=<id>

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import '@/styles/pages/leaderboard/index.css'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { can } from '@/domain/app/permissions'
import { ownsPlayer, sessionOf, setViewerOften, useSession, watchMe } from '@/application/account/session'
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
import { MatrixHoverLayer } from '../previews/MatrixHover'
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
  const [landed] = useState(view)
  const [still, setStill] = useState(false)
  if (!still && !sameView(landed, view)) setStill(true)
  // preload build details after the first paint
  useEffect(() => {
    markPage('leaderboard page mounted')
    preloadDetail()
  }, [])

  // reuse the header's session query and load each section independently
  useEffect(() => {
    watchMe()
    // the header polls the signed-in viewer more often while the leaderboard is open
    setViewerOften(true)
    return () => setViewerOften(false)
  }, [])
  // the order of the previous and next buttons is stored until the viewer leaves the boards
  const onBoard = view.page === 'board'
  useEffect(() => onBoard ? endRun : undefined, [onBoard])
  const me = useSession((s) => s.me)
  const session = useSession(sessionOf)
  // poll once for changed sources and invalidate the affected queries
  usePulse(view.page === 'board' ? view.resonatorId : null)
  const boards = useQuery(lbq.boards()).data ?? null
  const live = useQuery(lbq.live()).data ?? null
  // load viewer-specific counts and standings after session resolution
  const known = session !== 'unknown'
  // reuse the activity response or request one row for the date range on other pages
  const onActivity = view.page === 'activity'
  const todayHere = useQuery({ ...lbq.activity(ACTIVITY_ROWS, activityFrom()), select: todayOf, enabled: false })
  const todayRead = useQuery({ ...lbq.activity(1), select: todayOf, enabled: known && !onActivity })
  // both reads include the same strip, so show the newer response
  const today = (onActivity || todayHere.dataUpdatedAt > todayRead.dataUpdatedAt ? todayHere.data : todayRead.data) ?? null
  // the viewer's standings: every build of every uid they have, read privately
  const mine = useMyProfile(Boolean(me?.uids.length))
  // redirect nonowners who open a shared /me link to the public build URL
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
  const staff = can(me?.account?.roles ?? [], 'lb.reports.review')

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
        <MatrixHoverLayer />
        <LookEditorLayer />
        <BuildActionsHost />
      </div>
    </ScopeCtx.Provider>
  )
}

export default LeaderboardPage
