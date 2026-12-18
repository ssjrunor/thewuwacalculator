/*
  Author: Runor Ewhro
  description: a player's standing figures, and the summary for a pin, from their ranked builds.
*/

import type { PlayerBuild, PlayerProfileResponse, ScenarioSummary } from '@/domain/leaderboard/api'
import { formOf } from '../core/rows'
import { playerName } from '../core/text'

// a build with a board rank: the active card for its resonator, scored
type RankedBuild = PlayerBuild & { rank: number; score: number; damage: number; scenario: ScenarioSummary }
const isRanked = (b: PlayerBuild): b is RankedBuild => b.rank != null && b.score != null && b.damage != null && b.scenario != null
export const rankedOf = (profile: PlayerProfileResponse | null | undefined): RankedBuild[] => profile ? profile.builds.filter(isRanked) : []

const byStanding = (a: RankedBuild, b: RankedBuild) => a.rank / Math.max(1, a.total) - b.rank / Math.max(1, b.total)
const byDrawn = (a: PlayerBuild, b: PlayerBuild) => b.drawnAt - a.drawnAt

export interface Standing {
  // the ranked builds, best standing first
  builds: RankedBuild[]
  best: RankedBuild | null
  // builds in their board's top 10%
  top10: number
  // the median build's share of its board ranked above it, 0 to 100
  median: number | null
  first: number | null
  last: number | null
}

export function standingOf(profile: PlayerProfileResponse | null): Standing {
  const builds = rankedOf(profile).sort(byStanding)
  const shares = builds.map((b) => b.rank / Math.max(1, b.total) * 100)
  // first and latest are over every build, ranked or not
  const drawn = (profile?.builds ?? []).map((b) => b.drawnAt)
  return {
    builds,
    best: builds[0] ?? null,
    top10: shares.filter((s) => s <= 10).length,
    median: shares.length ? shares[Math.floor(shares.length / 2)] : null,
    first: drawn.length ? Math.min(...drawn) : null,
    last: drawn.length ? Math.max(...drawn) : null,
  }
}

// a pinned player's summary: their best ranked build, or their newest when none is ranked
export const pinOf = (profile: PlayerProfileResponse, standing: Standing) => {
  const lead = standing.best ?? [...profile.builds].sort(byDrawn)[0] ?? null
  return lead ? {
    uid: profile.uid,
    buildId: lead.buildId,
    name: playerName({ name: profile.name }),
    faces: [...new Set([...standing.builds, ...profile.builds].map(formOf))].slice(0, 3),
  } : null
}
