/*
  Author: Runor Ewhro
  description: preloads data and images for a leaderboard destination.
*/

import { useAppStore } from '@/application/state'
import { queryClient } from '@/shared/lib/queryClient'
import { profilesQuery } from '../profiles/query'
import { lbApi } from '../core/api/client'
import { ACTIVITY_ROWS, activityFrom, lbq } from '../core/api/queries'
import { picturesOf } from '../board/pictures'
import { boardQuery, NONE } from '../core/boardFilter'
import { boardScene } from '../core/game'
import { viewOf, type View } from '../core/routes'
import { restingOn } from '../hover/intent'
import { appApi } from '@/application/server/api'
import { appq } from '@/application/server/queries'

// a profile's first picture, without waiting for a slow one
const IMAGE_MS = 500
const image = (id: string | null | undefined) => {
  if (!id) return null
  const img = new Image()
  img.src = appApi.mediaUrl(id)
  return Promise.race([img.decode(), new Promise((done) => { window.setTimeout(done, IMAGE_MS) })])
}

function profileReady(asked: Promise<Awaited<ReturnType<typeof lbApi.player>>>): Promise<unknown> {
  return asked.then((p) => {
    const ref = p.uid ?? p.builds[0]?.buildId
    return Promise.allSettled([image(p.profile?.avatar), image(p.profile?.banner), ref ? queryClient.ensureQueryData(lbq.playerSocial(ref)) : null])
  })
}

function reads(view: View): unknown[] {
  const q = queryClient
  switch (view.page) {
    case 'activity': return [q.ensureQueryData(lbq.activity(ACTIVITY_ROWS, activityFrom())), q.ensureQueryData(lbq.boards())]
    case 'boards': return [q.ensureQueryData(lbq.boards())]
    case 'profiles': return [q.ensureInfiniteQueryData(lbq.profiles(profilesQuery(useAppStore.getState().ui.leaderboardPreferences.profiles)))]
    case 'board': {
      const id = view.resonatorId, scene = boardScene(id)
      return [q.ensureQueryData(lbq.live()), q.ensureQueryData(lbq.board(boardQuery(id, NONE, 0))), q.ensureQueryData(lbq.boardStats(id)),
        q.ensureQueryData(lbq.boardCounts(id)), q.ensureQueryData(lbq.boardSample({ resonatorId: id })), scene ? picturesOf(scene) : null]
    }
    case 'me': return [q.ensureQueryData(appq.me()).then((me) => me?.uids.length ? profileReady(q.ensureQueryData(lbq.myProfile())) : null)]
    case 'player': return [profileReady(q.ensureQueryData(lbq.player(view.who)))]
    case 'staff': return [q.ensureQueryData(lbq.staffReports()), q.ensureQueryData(lbq.staffUnverified())]
    case 'build': return [q.ensureQueryData(lbq.build(view.buildId))]
  }
}

// resolve on failure because the page displays its own error
export const readyFor = (view: View): Promise<unknown> => Promise.allSettled(reads(view))

// props for a link that preload its page when the pointer rests on it or it gets focus
export const readies = (path: string) => restingOn(() => void readyFor(viewOf(path.split(/[?#]/)[0])))
