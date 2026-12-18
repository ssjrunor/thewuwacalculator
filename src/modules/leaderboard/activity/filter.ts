/*
  Author: Runor Ewhro
  description: the activity list's filters in the server's form: a day, a kind (at #1, top 10, pinned, yours) and a
               search over player names and resonators.
*/

import type { ActivityRowsQuery, BoardsResponse } from '@/domain/leaderboard/api'
import type { LbActivityKind } from '@/domain/entities/leaderboardPreferences'
import { resName } from '../core/game'
import type { Pins } from '../viewer/pins'

// a page of the list past the newest entries, or under a filter
export const PAGE = 50

export const KINDS: Array<[LbActivityKind, string]> = [['', 'Everything'], ['top', 'At #1'], ['top10', 'Top 10'], ['pins', 'Pinned'], ['mine', 'Yours']]

export function activityFilter({ dayT, kind, pins, term, boards }: {
  // the picked day's local midnight
  dayT: number | null
  kind: LbActivityKind
  pins: Pins
  term: string
  boards: BoardsResponse['boards']
}): ActivityRowsQuery {
  const f: ActivityRowsQuery = { limit: PAGE }
  if (dayT != null) {
    const d = new Date(dayT)
    f.start = dayT; f.end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
  }
  if (kind === 'top') f.rank = 1
  if (kind === 'top10') f.rank = 10
  if (kind === 'mine') f.mine = true
  if (kind === 'pins') {
    f.boards = pins.boards
    f.uids = pins.players.flatMap((p) => p.uid ? [p.uid] : [])
    f.builds = pins.players.flatMap((p) => !p.uid && p.buildId ? [p.buildId] : [])
  }
  if (term) {
    f.q = term
    f.qBoards = boards.filter((b) => resName(b.resonatorId).toLowerCase().includes(term)).map((b) => b.resonatorId)
  }
  return f
}
