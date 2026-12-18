/*
  Author: Runor Ewhro
  description: the viewer's own profile, read privately with hidden builds and images pending approval; one query for
               the page's standings, their rows and their hover card.
*/

import { useQuery } from '@tanstack/react-query'
import type { PlayerProfileResponse } from '@/domain/leaderboard/api'
import { lbq } from '../core/api/queries'

// `on` only for a viewer with a uid. the result is gated too, because a disabled query returns cached data for its
// key, which can be the last viewer's
export function useMyProfile(on: boolean): PlayerProfileResponse | null {
  const data = useQuery({ ...lbq.myProfile(), enabled: on }).data ?? null
  return on ? data : null
}
