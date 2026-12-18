/*
  Author: Runor Ewhro
  description: a build's share address, /leaderboard/build/<id>: redirects to the viewer's own profile for their
               build, the player's profile for another's, or the board for an anonymous player. the site worker sets
               its link preview (src/cloudflare/leaderboardPages.ts).
*/

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { lbq } from '../core/api/queries'
import { ownsUid } from '../viewer/session'
import { errorText } from '../core/errors'
import { boardPath, LB, playerPath } from '../core/routes'
import { useScope } from '../core/scope'

export function BuildLink({ buildId }: { buildId: string }) {
  const { me, session } = useScope()
  const navigate = useNavigate()
  const read = useQuery(lbq.build(buildId))
  const build = read.data
  // wait for the viewer, because their own build opens on their own profile
  const known = session !== 'unknown'
  useEffect(() => {
    // ignore the cached data of a failed read, because the build may have been deleted
    if (!build || read.isError || !known) return
    const board = buildId.slice(0, buildId.lastIndexOf('-'))
    const to = ownsUid(me, build.uid) ? `${LB}/me`
      : build.anonymous || !build.uid && !build.slug ? boardPath(board)
      : playerPath({ uid: build.uid, buildId, slug: build.slug })
    navigate(`${to}?build=${encodeURIComponent(buildId)}`, { replace: true })
  }, [build, read.isError, known, me, buildId, navigate])
  return <main className="lpage"><div className="empty">{read.error ? errorText(read.error) : 'opening the build...'}</div></main>
}
