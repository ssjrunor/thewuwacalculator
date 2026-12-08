/*
  Author: Runor Ewhro
  description: loads what a leaderboard page shows first, so the page changes onto a drawn one. data already in the
               cache is ready as it is, and the page refetches behind it.
*/

import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../api/client'
import { ACTIVITY_ROWS, activityFrom, lbq } from '../api/queries'
import { picturesOf } from '../components/board/pictures'
import { boardQuery, NONE } from './boardFilter'
import { boardScene } from './format'
import { viewOf, type View } from './view'
import { restingOn } from '../hover/intent'

// the profiles index as it opens
export const PROFILES_FIRST = { sort: 'upload', reverse: false, region: undefined, q: undefined } as const

// a picture a profile opens with; a slow one comes in on the page
const IMAGE_MS = 500
const image = (id: string | null | undefined) => {
  if (!id) return null
  const img = new Image()
  img.src = lbApi.mediaUrl(id)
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
    case 'profiles': return [q.ensureInfiniteQueryData(lbq.profiles(PROFILES_FIRST))]
    case 'board': {
      const id = view.resonatorId, scene = boardScene(id)
      return [q.ensureQueryData(lbq.live()), q.ensureQueryData(lbq.board(boardQuery(id, NONE, 0))), q.ensureQueryData(lbq.boardStats(id)),
        q.ensureQueryData(lbq.boardCounts(id)), q.ensureQueryData(lbq.boardSample({ resonatorId: id })), scene ? picturesOf(scene) : null]
    }
    case 'me': return [q.ensureQueryData(lbq.me()).then((me) => me?.uids.length ? profileReady(q.ensureQueryData(lbq.myProfile())) : null)]
    case 'player': return [profileReady(q.ensureQueryData(lbq.player(view.who)))]
    case 'staff': return [q.ensureQueryData(lbq.staffReports()), q.ensureQueryData(lbq.staffUnverified())]
  }
}

// settles either way: a page that failed to load says so itself
export const readyFor = (view: View): Promise<unknown> => Promise.allSettled(reads(view))

// a link's props: its page starts loading once the pointer rests on it or the focus reaches it
export const readies = (path: string) => restingOn(() => void readyFor(viewOf(path.split(/[?#]/)[0])))
