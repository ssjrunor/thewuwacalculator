/*
  Author: Runor Ewhro
  description: the leaderboard's addresses: a board, player and build by path, and the page at an address. the route
               loader imports this before the page's code, so it imports only the seo index, the app routes and
               resonator identity.
*/

import { boardIdOf, sharedResonatorId } from '@/domain/leaderboard/identity'
import { slugOfSegment } from '@/domain/leaderboard/people'
import { APP_ROUTES } from '@/shared/lib/appRoutes'
import { SEO_EXTRAS } from '@/shared/lib/seoMetadata'

export const LB = APP_ROUTES.leaderboard

// a board's address is its resonator's slug (/leaderboard/jinhsi, /leaderboard/rover-aero) from the generated seo
// index (tools/seo/buildSeoExtras.mjs), or its shared id while the index lacks it
const BOARDS = Object.values(SEO_EXTRAS.boards)
const SLUG_BY_BOARD = new Map(BOARDS.map((board) => [board.id, board.slug]))
const BOARD_BY_SLUG = new Map(BOARDS.map((board) => [board.slug, board.id]))
export const boardPath = (resonatorId: string) => `${LB}/${SLUG_BY_BOARD.get(boardIdOf(resonatorId)) ?? sharedResonatorId(resonatorId)}`
export const boardOfPath = (part: string): string | null => {
  const named = BOARD_BY_SLUG.get(part)
  if (named) return named
  const id = boardIdOf(part)
  return /^\d{4}$/.test(id) && !SLUG_BY_BOARD.has(id) ? id : null
}

// a player by their account's address slug, by uid, or by one of their builds when the uid is hidden; null for an
// anonymous one
export interface Who { uid: string | null; buildId: string; slug?: string; anonymous?: boolean }

export const playerPath = (who: Who) => who.slug ? `${LB}/p/${encodeURIComponent(who.slug)}`
  : who.uid ? `${LB}/player/${who.uid}` : `${LB}/player/build/${who.buildId}`

// a build's share address (/leaderboard/build/<id>), with the build's own link preview; it opens on the player's
// profile, or the board for an anonymous player (page/BuildLink.tsx)
export const buildPath = (buildId: string) => `${LB}/build/${encodeURIComponent(buildId)}`

export type View =
  | { page: 'activity' }
  | { page: 'boards' }
  | { page: 'profiles' }
  | { page: 'board'; resonatorId: string }
  | { page: 'me' }
  | { page: 'staff' }
  | { page: 'player'; who: Who }
  // a build's share address, which redirects to the page the build opens on (BuildLink)
  | { page: 'build'; buildId: string }

const decoded = (part: string) => { try { return decodeURIComponent(part) } catch { return part } }

export function viewOf(pathname: string): View {
  const rest = pathname.slice(LB.length).split('/').filter(Boolean)
  if (rest[0] === 'boards') return { page: 'boards' }
  if (rest[0] === 'profiles') return { page: 'profiles' }
  if (rest[0] === 'me') return { page: 'me' }
  if (rest[0] === 'staff') return { page: 'staff' }
  if (rest[0] === 'p') return { page: 'player', who: { uid: null, buildId: '', slug: slugOfSegment(decoded(rest[1] ?? '')) } }
  if (rest[0] === 'build' && rest[1]) return { page: 'build', buildId: decodeURIComponent(rest[1]) }
  if (rest[0] === 'player') return rest[1] === 'build' ? { page: 'player', who: { uid: null, buildId: rest[2] ?? '' } } : { page: 'player', who: { uid: rest[1] ?? null, buildId: '' } }
  const board = boardOfPath(rest[0] ?? '')
  if (board) return { page: 'board', resonatorId: board }
  return { page: 'activity' }
}

const keyOf = (v: View) => v.page === 'board' ? `board ${v.resonatorId}` : v.page === 'build' ? `build ${v.buildId}` : v.page === 'player' ? `player ${v.who.slug ?? v.who.uid ?? v.who.buildId}` : v.page
export const sameView = (a: View, b: View) => keyOf(a) === keyOf(b)
