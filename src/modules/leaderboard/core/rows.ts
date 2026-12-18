/*
  Author: Runor Ewhro
  description: the leaderboard's build row types: Listed, a ranked build (board rows and each board's #1), and Row,
               which may be unranked (a player's builds and activity entries).
*/

import type { ActivityRow, BoardRow, BuildStats, PlayerBuild, PlayerProfileResponse, RowLook, ScenarioSummary, SetPieces } from '@/domain/leaderboard/api'
import { sharedResonatorId } from '@/domain/leaderboard/identity'

export interface Listed {
  buildId: string
  // the board it ranks on; faces use formId
  resonatorId: string
  // the resonator on the card: a rover's own gender form
  formId: string
  rank: number
  // the board's size; 0 when unknown
  total: number
  // null when the player hides their uid
  uid: string | null
  name: string | null
  region: string | null
  // the player shows as Anonymous: the region alone, without a profile
  anonymous?: boolean
  sequence: number
  score: number
  // the board's damage figure, unused for ranking
  damage: number
  // the loop average, the DPR a row shows; null until scored
  dpr: number | null
  scenario: ScenarioSummary
  stats: BuildStats | null
  sets: SetPieces[]
  // when kuro first drew the card, or when an activity entry was uploaded
  at: number
  // a tuned player's look, for rows outside their profile; absent on the profile itself
  look?: RowLook | null
  // the player's account address slug, for linking a row to /leaderboard/p/<slug>
  slug?: string
}

// a listed build that may have no board rank (being scored, or no verified team scores it), with a blank rank and
// score
export interface Row extends Omit<Listed, 'rank' | 'score' | 'damage' | 'scenario'> {
  rank: number | null
  score: number | null
  damage: number | null
  scenario: ScenarioSummary | null
  // the weapon on the card, shown for a row with no scenario
  weaponId?: string | null
  scoring?: boolean
  // false for a build read from an uploaded image, which has a score and no rank
  verified?: boolean
  // its place on the board if it were verified, excluded from `total`
  wouldRank?: number
  // whether the viewer hid this build, set only on their own profile
  hidden?: boolean
}

// "#14 of 5,001": the rank an unverified build would have if verified, counting itself; null without one
export const wouldBe = (x: { wouldRank?: number | null; total: number }): string | null => x.wouldRank == null ? null
  : `#${x.wouldRank.toLocaleString('en-US')} of ${(x.total + 1).toLocaleString('en-US')}`

// one-word reason a row has no rank; null when ranked
export const unrankedWord = (x: Pick<Row, 'rank' | 'scoring' | 'verified'>): string | null => x.rank != null ? null
  : x.scoring ? 'Scoring' : x.verified === false ? 'Unverified' : 'Unranked'

// the resonator shown for a build: the card's form, or the shared id for a stored response without one
export const formOf = (x: { resonatorId: string; formId?: string }) => x.formId ?? sharedResonatorId(x.resonatorId)

export const fromBoard = (resonatorId: string, total: number, row: BoardRow): Listed => ({
  buildId: row.buildId, resonatorId, formId: formOf({ resonatorId, formId: row.formId }), rank: row.rank, total, uid: row.uid, name: row.name, region: row.region, anonymous: row.anonymous,
  sequence: row.sequence, score: row.score, damage: row.damage, scenario: row.scenario, stats: row.stats ?? null, sets: row.sets ?? [], dpr: row.dpr ?? null, at: row.drawnAt, look: row.look ?? null, slug: row.slug,
})

export const fromPlayer = (profile: PlayerProfileResponse, build: PlayerBuild): Row => ({
  buildId: build.buildId, resonatorId: build.resonatorId, formId: formOf(build), rank: build.rank, total: build.total, uid: profile.uid, name: profile.name, slug: profile.slug,
  region: profile.region, sequence: build.sequence, score: build.score, damage: build.damage, scenario: build.scenario,
  stats: build.stats ?? null, sets: build.sets ?? [], dpr: build.dpr ?? null, at: build.drawnAt,
  weaponId: build.weaponId, scoring: build.scoring, verified: build.verified, wouldRank: build.wouldRank, hidden: build.hidden,
})

// every upload is listed as a build; one not on its board (scoring, or no team can score it) is unranked
export const fromActivity = (row: ActivityRow): Row => ({
  buildId: row.buildId, resonatorId: row.resonatorId, formId: formOf(row), rank: row.score != null ? row.rank : null,
  total: row.total ?? 0, uid: row.uid, name: row.name, region: row.region, anonymous: row.anonymous, sequence: row.sequence ?? 0,
  score: row.score, damage: row.damage, scenario: row.scenario, stats: row.stats ?? null, sets: row.sets ?? [], dpr: row.dpr ?? null,
  at: row.at, weaponId: row.weaponId, scoring: row.scoring, look: row.look ?? null, slug: row.slug,
})

// best score first, unverified builds after every verified one
const byScore = (a: { score: number | null; verified?: boolean }, b: { score: number | null; verified?: boolean }) =>
  Number(a.verified === false) - Number(b.verified === false) || (b.score ?? -1) - (a.score ?? -1)

// the order of a player's builds in the profile header and hover card: featured builds in the owner's order, then
// each other board's best scored build, best first, then the newest build of each board without a score. unverified
// builds count only on a board without a verified one, after the verified ones
export function playerRun<T extends { buildId: string; resonatorId: string; score: number | null; verified?: boolean }>(builds: T[], featured: readonly string[],
  at: (x: T) => number): { picked: T[]; run: T[] } {
  const byId = new Map(builds.map((x) => [x.buildId, x]))
  const picked = featured.map((id) => byId.get(id)).filter((x): x is T => Boolean(x))
  const held = new Set(picked.map((x) => x.resonatorId))
  const best = new Map<string, T>()
  const newest = new Map<string, T>()
  for (const x of builds) {
    if (held.has(x.resonatorId)) continue
    if (x.score == null) {
      const was = newest.get(x.resonatorId)
      if (!was || at(x) > at(was)) newest.set(x.resonatorId, x)
      continue
    }
    const was = best.get(x.resonatorId)
    if (!was || (byScore(x, was) || at(was) - at(x)) < 0) best.set(x.resonatorId, x)
  }
  const unscored = [...newest.values()].filter((x) => !best.has(x.resonatorId)).sort((a, b) => at(b) - at(a))
  return { picked, run: [...picked, ...[...best.values()].sort(byScore), ...unscored] }
}

// a scenario's team without its scored resonator. teammates come from the scenario, so a rover among them uses the
// shared id
export const matesOf = (members: readonly string[], scored: string) =>
  members.map(sharedResonatorId).filter((id) => id !== sharedResonatorId(scored))
export const teammates = (x: { resonatorId: string; scenario: ScenarioSummary }) => matesOf(x.scenario.members, x.resonatorId)
