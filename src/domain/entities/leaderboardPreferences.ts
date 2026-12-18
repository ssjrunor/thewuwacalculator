/*
  Author: Runor Ewhro
  description: the leaderboard's saved view choices: each list's sort, filters and view, and each board's filters.
*/

import type { ProfileSort } from '@/domain/leaderboard/api'

// the board index: its sort and attribute filter
export const LB_INDEX_SORTS = ['score', 'total', 'dmg', 'at', 'mine'] as const
export type LbIndexSort = (typeof LB_INDEX_SORTS)[number]
export const LB_ATTRIBUTES = ['', 'aero', 'glacio', 'spectro', 'fusion', 'electro', 'havoc'] as const
export type LbAttribute = (typeof LB_ATTRIBUTES)[number]

// a board's builds, and a profile's builds; 'res' sorts a profile's builds by resonator name
export const LB_BOARD_SORTS = ['score', 'rank', 'cv', 'stat', 'er', 'dmg'] as const
export type LbBoardSort = (typeof LB_BOARD_SORTS)[number]
export const LB_PROFILE_SORTS = ['score', 'rank', 'res', 'cv', 'er', 'dmg'] as const
export type LbProfileSort = (typeof LB_PROFILE_SORTS)[number]

// the profile list, sorted on the server
export const LB_PROFILES_SORTS = ['upload', 'age', 'builds', 'name'] as const satisfies readonly ProfileSort[]

// the activity feed's rows: everything, new #1s, top 10s, pinned players' or the viewer's
export const LB_ACTIVITY_KINDS = ['', 'top', 'top10', 'pins', 'mine'] as const
export type LbActivityKind = (typeof LB_ACTIVITY_KINDS)[number]

// erMin and erMax are Energy Regen bounds in ER_STEP percent: at least erMin, under erMax; null leaves that end open
export interface LbBoardFilter {
  team: string | null
  weapon: string | null
  region: string | null
  sequence: number | null
  erMin: number | null
  erMax: number | null
}
export const LB_NO_FILTER: LbBoardFilter = { team: null, weapon: null, region: null, sequence: null, erMin: null, erMax: null }

export interface LeaderboardPreferences {
  index: { sort: LbIndexSort; attribute: LbAttribute }
  // the sort and dial view shared by every board, and filters by board id, stored only for boards with a filter
  board: { sort: LbBoardSort; statView: boolean; filters: Record<string, LbBoardFilter> }
  profiles: { sort: ProfileSort; reverse: boolean; region: string }
  profile: { sort: LbProfileSort }
  activity: { kind: LbActivityKind }
  pinned: { tab: 'players' | 'boards'; order: 'new' | 'az' }
}

export function makeDefaultLeaderboardPreferences(): LeaderboardPreferences {
  return {
    index: { sort: 'score', attribute: '' },
    board: { sort: 'score', statView: false, filters: {} },
    profiles: { sort: 'upload', reverse: false, region: '' },
    profile: { sort: 'score' },
    activity: { kind: '' },
    pinned: { tab: 'players', order: 'new' },
  }
}

export const isNoFilter = (f: LbBoardFilter) => f.team == null && f.weapon == null && f.region == null && f.sequence == null
  && f.erMin == null && f.erMax == null
