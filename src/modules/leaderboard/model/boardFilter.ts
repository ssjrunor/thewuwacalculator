/*
  Author: Runor Ewhro
  description: a board's filters and the request for a page of it.
*/

// builds a page holds
export const PAGE = 100

export interface Filter { team: string | null; weapon: string | null; region: string | null; sequence: number | null }
export const NONE: Filter = { team: null, weapon: null, region: null, sequence: null }

export const boardQuery = (resonatorId: string, f: Filter, offset?: number) => ({
  resonatorId, team: f.team ?? undefined, weapon: f.weapon ?? undefined, region: f.region ?? undefined, sequence: f.sequence ?? undefined,
  offset: offset || undefined, limit: PAGE,
})
