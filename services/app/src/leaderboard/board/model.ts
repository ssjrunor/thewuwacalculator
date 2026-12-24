/*
  Author: Runor Ewhro
  description: a board's rows and codes, and the pure rules shared by its parts: build, job and cell states, player
               flags, the ranked cell, region keys, build visibility, facet numbering and a build's entries.
*/

import { ER_STEP } from '@lb/contract/api'
import { canonicalJson } from '@lb/contract/canonical'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { unpackSnapshot } from '../shared/snapshotPack.ts'
import { PACKED_STATS_BYTES, unpackStats } from '../shared/statsPack.ts'
import { pickRanked, rankedWeapons } from './weaponMatch.ts'
import { type CellDef, type Lane, type PlayerFacts, type WeaponMatch, BUILD_STATE } from '../shared/board.ts'
import { IDLE_BUDGET } from '../shared/governor.ts'

// build states; every stored build is active and ranked as itself
export const STATE = BUILD_STATE

export const JOB = { scoring: 0, scored: 1, failed: 2 } as const

export const CELL_STATUS = { ok: 0, unsupported: 1, error: 2 } as const

// a code table's names by code
export const namesOf = <K extends string>(codes: Record<K, number>): Record<number, K> =>
  Object.fromEntries(Object.entries(codes).map(([name, code]) => [code, name])) as Record<number, K>

export const PLAYER_FLAG = { hideUid: 1, masked: 2, unlisted: 4 } as const

export const RULESET = { rolling: 0, live: 1, archived: 2, cancelled: 3 } as const

export interface CellInfo extends CellDef {
  teamFacet: number
  weaponFacet: number
  cellFacet: number
}

export interface RulesetInfo {
  rs: number
  id: string
  state: number
  // on a rolling ruleset: the ruleset its fan-out offers old scores from, or null
  reuseFrom: number | null
  cells: Map<number, CellInfo>
  // the facets of a team key and a weapon id, and the cell the two select together
  teams: Map<string, number>
  weapons: Map<number, number>
  pairs: Map<string, CellInfo>
  // off-board build weapons to the board weapons they rank on (weaponMatch.ts); null until the ruleset's weapon catalog
  // is read, when off-board weapons rank on every weapon
  weaponMatch: WeaponMatch | null
}

export interface BuildRow {
  id: number
  uid: number
  seq: number
  state: number
  owner_hidden_at: number | null
  card: string
  snap_h: string
  snap: Uint8Array
  card_stats: Uint8Array | null
  drawn_at: number
  created_at: number
  last_seen_at: number
  ended_at: number | null
  scored_at: number | null
  upload_sent: number | null
  verified: number
}

export interface JobRow {
  build: number
  gen: number
  expected: number
  done: number
  status: number
  best_cell: number | null
  best_q: number | null
  lane: number
  created_at: number
  progress_at: number
  sent_at: number | null
  finished_at: number | null
  resumes: number
  detail_at: number | null
  listed_sr: number | null
  detail_from: number | null
}

export interface PlayerRow {
  uid: number
  name: string | null
  region: number | null
  flags: number
  ver: number
  sent: number | null
}

// one entry of a listed build: its value on a facet and the source cell
export interface FacetEntry {
  facet: number
  q: number
  cell: number
}

// the kinds of score health tallies (x<rs>)
export const DEFECT = { error: 0, overPerfect: 1 } as const

// the number of slots in a ruleset's score blob: one per cell number
export const slotsOf = (info: RulesetInfo) => Math.max(0, ...info.cells.keys()) + 1

export const LANE_CODE: Record<Lane, number> = { interactive: 0, bulk: 1 }


// staged entries one rebuild step copies into the new entries table, in rank order, with their counts
export const SORT_ROWS = 20_000

// the sliced walks over a board's builds (store.walks)
export const WALKS = ['rescore', 'fill'] as const

// maximum builds per group message; about 300 B each, well under the queue's 128 KB message limit
export const GROUP_MAX = 200

// cpu budget per group: a scorer batch runs two, within the scorer's 300 s cpu limit even at twice the estimate. a
// worker cannot measure its own time because its clock advances only on i/o
export const GROUP_BUDGET_MS = 60_000

// the wait of staged cells for more builds with their program before a smaller group is sent
export const GROUP_WAIT_MS = 5_000

// open bulk jobs per ruleset fan-out outside a governed rollout: the walk admits more builds as these finish, which
// limits the queue to a few minutes of this board's work, below the stall window. a governed rollout sets its own
// (leaderboard/shared/governor.ts BoardBudget)
export const OPEN_BULK_JOBS = IDLE_BUDGET.openJobs

// the order used to select the best cell row of a set: higher score, then higher damage, then the lower scenario id
export function better(a: { q: number; damage: number; key: string }, b: { q: number; damage: number; key: string }): boolean {
  return a.q > b.q || (a.q === b.q && (a.damage > b.damage || (a.damage === b.damage && a.key < b.key)))
}

export const weaponMatchKey = (rs: number) => `weapon_match_${rs}`

// a build's own weapon id, or null when it was read without one or the snapshot cannot be read
export function snapshotWeapon(snap: Uint8Array | null): string | null {
  if (!snap) return null
  try {
    return unpackSnapshot(snap).weapon.id
  } catch {
    return null
  }
}

// a build's board cell from its score rows: its best scored cell on the weapons it ranks on (weaponMatch.ts)
export function rankedCell(info: RulesetInfo, rows: Iterable<{ cell: number; status: number; q: number | null; damage: number | null }>,
  weapon: string | null): { cell: number; q: number; damage: number; key: string } | null {
  const scored = [...rows].flatMap((row) => row.status === CELL_STATUS.ok && row.q != null && row.damage != null
    ? [{ cell: row.cell, q: row.q, damage: row.damage, key: info.cells.get(row.cell)!.key }] : [])
  return pickRanked(scored, (cell) => info.cells.get(cell)!.weaponId, rankedWeapons(info.weapons, info.weaponMatch, weapon), better)
}

// a 53-bit hash of a text (cyrb53), stored per sent op to detect whether the next one differs
export function hash53(text: string): number {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

// a player's region key: their server (1-5 for digits 5-9), or 0 when they hide their uid without being masked
export function regionKey(player: Pick<PlayerRow, 'region' | 'flags'> | null): number {
  if (!player) return 0
  if (player.flags & PLAYER_FLAG.hideUid && !(player.flags & PLAYER_FLAG.masked)) return 0
  return player.region != null && player.region >= 5 && player.region <= 9 ? player.region - 4 : 0
}

// whether a build shows on the boards and in the activity feed: stored, verified, not hidden by its owner, and its
// player listed
export const shownBuild = (build: Pick<BuildRow, 'state' | 'verified' | 'owner_hidden_at'>, playerFlags: number) =>
  build.state === STATE.active && build.verified === 1 && build.owner_hidden_at == null && !(playerFlags & PLAYER_FLAG.unlisted)

export const flagsOf = (facts: PlayerFacts) =>
  (facts.hideUid ? PLAYER_FLAG.hideUid : 0) | (facts.masked ? PLAYER_FLAG.masked : 0) | (facts.unlisted ? PLAYER_FLAG.unlisted : 0)

// a build's scoring inputs: the levels of the resonator, its skills and the weapon are left out because scenarios max
// them. the first echo is the main echo, and the order of the others has no effect
export const scoredKey = (snapshot: BuildSnapshot): string => {
  const [first, ...others] = [...snapshot.echoes].sort((a, b) => a.slot - b.slot).map((echo) => canonicalJson({ ...echo, slot: 0 }))
  return canonicalJson({ resonator: snapshot.resonator.id, sequence: snapshot.resonator.sequence, weapon: snapshot.weapon.id,
    first: first ?? null, others: others.sort() })
}

// a build's entries on a ruleset from its score rows: its best cell, its best per team and per weapon, every cell
export function entriesOf(info: RulesetInfo, rows: Iterable<{ cell: number; status: number; q: number | null; damage: number | null }>, bestCell: number,
  bestQ: number): FacetEntry[] {
  const entries: FacetEntry[] = [{ facet: 0, q: bestQ, cell: bestCell }]
  const groups = new Map<number, { q: number; damage: number; key: string; cell: number }>()
  for (const row of rows) {
    if (row.status !== CELL_STATUS.ok || row.q == null || row.damage == null) continue
    const cell = info.cells.get(row.cell)!
    const candidate = { q: row.q, damage: row.damage, key: cell.key, cell: row.cell }
    entries.push({ facet: cell.cellFacet, q: row.q, cell: row.cell })
    for (const facet of [cell.teamFacet, cell.weaponFacet]) {
      const held = groups.get(facet)
      if (!held || better(candidate, held)) groups.set(facet, candidate)
    }
  }
  for (const [facet, held] of groups) entries.push({ facet, q: held.q, cell: held.cell })
  return entries
}

export function infoOf(rs: number, id: string, state: number, reuseFrom: number | null, cells: CellInfo[],
  weaponMatch: WeaponMatch | null): RulesetInfo {
  return {
    rs, id, state, reuseFrom, weaponMatch,
    cells: new Map(cells.map((cell) => [cell.cell, cell])),
    teams: new Map(cells.map((cell) => [cell.teamKey, cell.teamFacet])),
    weapons: new Map(cells.map((cell) => [cell.weaponId, cell.weaponFacet])),
    pairs: new Map(cells.map((cell) => [`${cell.teamKey}|${cell.weaponId}`, cell])),
  }
}

// a build's Energy Regen band: its Energy Regen in whole ER_STEP percent steps, -1 without readable stats. a range
// [min, max) contains a build exactly when its band is in [min / ER_STEP, max / ER_STEP)
export function erBand(stats: Uint8Array | null | undefined): number {
  if (!stats || stats.byteLength !== PACKED_STATS_BYTES) return -1
  const er = unpackStats(stats).energyRegen
  return Number.isFinite(er) ? Math.max(0, Math.floor(er / ER_STEP)) : -1
}

export interface ScoreRow {
  cell: number
  status: number
  q: number | null
  damage: number | null
  dpr: number | null
  flags: number
  reason: number | null
}

// what one write changed, for the outbox ops queued at its end
export interface WriteScope {
  uids: Set<number>
  uploads: Set<number>
  // builds whose verification state may have changed
  reviews: Set<number>
  // builds whose live scoring started or ended outside the bulk lane, for rewriting their activity rows
  // (upload_changed)
  scoring: Set<number>
  // outbox ops queued by the write
  pushed: number
}
