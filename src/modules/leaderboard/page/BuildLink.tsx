/*
  Author: Runor Ewhro
  description: opens a shared build on the corresponding profile.
*/

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { lbq } from '../core/api/queries'
import { ownsUid } from '@/application/account/session'
import { errorText } from '@/application/server/errors'
import { boardPath, LB, playerPath } from '../core/routes'
import { useScope } from '../core/scope'

export function BuildLink({ buildId }: { buildId: string }) {
  const { me, session } = useScope()
  const navigate = useNavigate()
  const read = useQuery(lbq.build(buildId))
  const build = read.data
  // resolve the viewer before routing an owner to their own profile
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
