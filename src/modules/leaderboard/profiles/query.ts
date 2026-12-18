/*
  Author: Runor Ewhro
  description: the profiles index query for the viewer's saved order and server and a search, shared by the page and
               its preload (page/ready.ts) as one cache entry.
*/

import type { LeaderboardPreferences } from '@/domain/entities/leaderboardPreferences'
import type { ProfilesQuery } from '@/domain/leaderboard/api'

export const profilesQuery = (prefs: LeaderboardPreferences['profiles'], q = ''): Omit<ProfilesQuery, 'offset'> =>
  ({ sort: prefs.sort, reverse: prefs.reverse, region: prefs.region || undefined, q: q || undefined })
