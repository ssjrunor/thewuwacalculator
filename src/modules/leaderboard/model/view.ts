/*
  Author: Runor Ewhro
  description: the leaderboard's pages by their address, and whether two addresses are the same page.
*/

import { boardOfPath, LB } from './listed'
import type { Who } from './players'

export type View =
  | { page: 'activity' }
  | { page: 'boards' }
  | { page: 'profiles' }
  | { page: 'board'; resonatorId: string }
  | { page: 'me' }
  | { page: 'staff' }
  | { page: 'player'; who: Who }

export function viewOf(pathname: string): View {
  const rest = pathname.slice(LB.length).split('/').filter(Boolean)
  if (rest[0] === 'boards') return { page: 'boards' }
  if (rest[0] === 'profiles') return { page: 'profiles' }
  if (rest[0] === 'me') return { page: 'me' }
  if (rest[0] === 'staff') return { page: 'staff' }
  if (rest[0] === 'player') return rest[1] === 'build' ? { page: 'player', who: { uid: null, buildId: rest[2] ?? '' } } : { page: 'player', who: { uid: rest[1] ?? null, buildId: '' } }
  const board = boardOfPath(rest[0] ?? '')
  if (board) return { page: 'board', resonatorId: board }
  return { page: 'activity' }
}

const keyOf = (v: View) => v.page === 'board' ? `board ${v.resonatorId}` : v.page === 'player' ? `player ${v.who.uid ?? v.who.buildId}` : v.page
export const sameView = (a: View, b: View) => keyOf(a) === keyOf(b)
