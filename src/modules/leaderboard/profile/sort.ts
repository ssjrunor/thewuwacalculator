/*
  Author: Runor Ewhro
  description: the sorts of a profile's build list: a board's columns, with # as the rank on the build's own board and
               Resonator by name.
*/

import type { LbProfileSort } from '@/domain/entities/leaderboardPreferences'
import { cvGrade } from '../core/game'
import type { Row } from '../core/rows'

// sortable column heads as on a board; # is the rank on the build's own board, and Resonator sorts by name
export type Sort = LbProfileSort
// unranked builds sort after the ranked ones on standing, and after the scored ones on score, where unverified builds
// follow the verified ones
const UNVERIFIED_BELOW = 1e6
export const SORT_BY: Record<Exclude<Sort, 'res'>, (x: Row) => number> = {
  rank: (x) => x.rank == null ? -Infinity : -x.rank / Math.max(1, x.total), cv: (x) => x.stats ? cvGrade(x.stats) : -1e9,
  er: (x) => x.stats?.energyRegen ?? -1, dmg: (x) => x.dpr ?? -1,
  score: (x) => x.score == null ? -Infinity : x.verified === false ? x.score - UNVERIFIED_BELOW : x.score,
}
