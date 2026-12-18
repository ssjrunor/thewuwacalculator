/*
  Author: Runor Ewhro
  description: board filters and the page requests built from them.
*/

import type { BoardQuery } from '@/domain/leaderboard/api'
import { LB_NO_FILTER, type LbBoardFilter } from '@/domain/entities/leaderboardPreferences'

// the step the Energy Regen filter moves in, in percent
export { ER_STEP } from '@/domain/leaderboard/api'

// builds per page
export const PAGE = 100

// a board's filters, remembered per board (LeaderboardPreferences)
export type Filter = LbBoardFilter
export const NONE: Filter = LB_NO_FILTER

export const erSet = (f: Filter) => f.erMin != null || f.erMax != null
// filtered on the server: team, weapon, server or sequence
export const serverFiltered = (f: Filter) => Boolean(f.team || f.weapon || f.region || f.sequence != null)

// an Energy Regen range as the board shows it
export const erText = (min: number | null, max: number | null) =>
  min != null && max != null ? `${min}–${max}%` : min != null ? `${min}%+` : max != null ? `under ${max}%` : 'any'

// the server's request for a page at an offset, under every filter but Energy Regen (erQuery)
export const boardQuery = (resonatorId: string, f: Filter, offset?: number): BoardQuery => ({
  resonatorId, team: f.team ?? undefined, weapon: f.weapon ?? undefined, region: f.region ?? undefined, sequence: f.sequence ?? undefined,
  offset: offset || undefined, limit: PAGE,
})

// the server's request for a page of an Energy Regen range, continuing from the last page's `next`
export const erQuery = (resonatorId: string, f: Filter, after?: string | null): BoardQuery => ({
  ...boardQuery(resonatorId, f), erMin: f.erMin ?? undefined, erMax: f.erMax ?? undefined, after: after ?? undefined,
})
