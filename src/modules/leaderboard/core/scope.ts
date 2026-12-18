/*
  Author: Runor Ewhro
  description: the page state shared by every leaderboard view: the viewer, the boards' sizes, and navigation.
*/

import { createContext, useContext } from 'react'
import type { BoardsResponse, LiveRulesetResponse, MeResponse, PlayerProfileResponse } from '@/domain/leaderboard/api'
import type { View } from './routes'

// the viewer's state: no response yet, signed out (a 401), or signed in
export type Session = 'unknown' | 'out' | 'in'

export interface GoHow {
  // replaces the current history entry
  replace?: boolean
  // the side of the next board: 1 the right, -1 the left
  by?: number
}

export interface ScopeCtxValue {
  // the viewer, from the chrome's /me reader; null while unknown and when signed out (session distinguishes them)
  me: MeResponse | null
  session: Session
  // the viewer's own standings; null when signed out
  mine: PlayerProfileResponse | null
  boards: BoardsResponse | null
  live: LiveRulesetResponse | null
  // navigate inside the leaderboard once the page is loaded (scrolls to the top)
  go: (path: string, how?: GoHow) => void
  // whether this board's text is animating out for the next board
  leaving: boolean
  // a player's page path: by uid, or by one of their builds when the uid is hidden; /me for the viewer
  playerTo: (who: { uid: string | null; buildId: string; slug?: string }) => string
  // prefetch a page's first data (page/ready.ts) so it renders complete on navigation
  warm: (view: View) => void
}

export const ScopeCtx = createContext<ScopeCtxValue | null>(null)

export function useScope(): ScopeCtxValue {
  const value = useContext(ScopeCtx)
  if (!value) throw new Error('useScope outside the leaderboard')
  return value
}
