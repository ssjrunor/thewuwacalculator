/*
  Author: Runor Ewhro
  description: shares viewer state, board counts and navigation between leaderboard pages.
*/

import { createContext, useContext } from 'react'
import type { BoardsResponse, LiveRulesetResponse, PlayerProfileResponse } from '@/domain/leaderboard/api'
import type { MeResponse } from '@/domain/app/api'
import type { Session } from '@/application/account/session'
import type { View } from './routes'

export interface GoHow {
  // replaces the current history entry
  replace?: boolean
  // the side of the next board: 1 the right, -1 the left
  by?: number
}

export interface ScopeCtxValue {
  // session state distinguishes a pending viewer request from a signed-out session
  me: MeResponse | null
  session: Session
  // viewer standings or null when signed out
  mine: PlayerProfileResponse | null
  boards: BoardsResponse | null
  live: LiveRulesetResponse | null
  // navigate inside the leaderboard once the page is loaded (scrolls to the top)
  go: (path: string, how?: GoHow) => void
  leaving: boolean
  // use /me for the viewer and a build link for players with hidden UIDs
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
