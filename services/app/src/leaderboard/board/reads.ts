/*
  Author: Runor Ewhro
  description: board reads: pages, totals per team and weapon, a build's rank per cell, its standing, the score field
               and the stat sample. each read costs its page plus at most one bucket (rank.ts), and rows are in board
               form for the api to convert.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'
import { countEchoSets } from '@lb/scoring'
import { bucketHigh, bucketLow, BUCKETS, fromQ } from '../shared/score.ts'
import { snapshotEchoSets, unpackSnapshot } from '../shared/snapshotPack.ts'
import { bucketStartNs, NO_FILTER, srSql } from './rank.ts'
import type { BoardStore } from './store.ts'
import type {
  BuildView, CellView, Counts, ErCursor, ErPage, ErRange, FacetPick, Page, PageRow, RowView, SrFilter, Standing,
} from '../shared/board.ts'
import { type BuildRow, CELL_STATUS, JOB, namesOf, type RulesetInfo, shownBuild, STATE } from './model.ts'

// the facet a team and weapon select, or null when the ruleset has no such team, weapon or pair (an empty board)
export function facetOf(info: RulesetInfo, pick: FacetPick): number | null {
  if (pick.team != null && pick.weapon != null) return info.pairs.get(`${pick.team}|${pick.weapon}`)?.cellFacet ?? null
  if (pick.team != null) return info.teams.get(pick.team) ?? null
  if (pick.weapon != null) return info.weapons.get(pick.weapon) ?? null
  return 0
}

interface EntryRow {
  ns: number
  build: number
  sr: number
  cell: number
}

// ranks for a page in board order, matching RANK(): the first row is one more than the entries above its score, a
// lower score takes its own position, and an equal score shares the rank above
export function rankPage<T extends { q: number }>(rows: T[], offset: number, firstRank: number): Array<T & { rank: number }> {
  let rank = firstRank
  return rows.map((row, index) => {
    if (index > 0 && row.q < rows[index - 1].q) rank = offset + index + 1
    return { ...row, rank }
  })
}

// the entries at `offset`..`offset + limit` of a facet, in rank order
function entryPage(store: BoardStore, rs: number, facet: number, filter: SrFilter, offset: number, limit: number): EntryRow[] {
  const index = store.rank(rs)
  const at = index.locate(facet, filter, offset)
  if (!at) return []
  const sr = srSql(filter)
  return store.sql.all<EntryRow>(`SELECT ns, build, sr, cell FROM e${rs} WHERE facet = ? AND ns >= ?${sr.sql}
    ORDER BY ns, build LIMIT ? OFFSET ?`, facet, bucketStartNs(at.bucket), ...sr.binds, limit, at.skip)
}

// one board page: the live ruleset by default, a team/weapon facet, and a seq/server filter
export function page(store: BoardStore, query: { rs?: number; pick?: FacetPick; filter?: SrFilter; offset: number; limit: number }): Page | null {
  const rs = query.rs ?? store.liveRs
  const info = rs == null ? undefined : store.ruleset(rs)
  if (!info) return null
  const filter = query.filter ?? NO_FILTER
  const facet = facetOf(info, query.pick ?? { team: null, weapon: null })
  if (facet == null) return { rulesetId: info.id, total: 0, offset: query.offset, rows: [] }
  const index = store.rank(info.rs)
  const total = index.total(facet, filter)
  const entries = entryPage(store, info.rs, facet, filter, query.offset, query.limit).map((entry) => ({ ...entry, q: -entry.ns }))
  if (!entries.length) return { rulesetId: info.id, total, offset: query.offset, rows: [] }
  const first = index.rank(facet, filter, entries[0].q)
  const rows = rankPage(entries, query.offset, first).map((entry) => rowOf(store, info, entry))
  return { rulesetId: info.id, total, offset: query.offset, rows }
}

export const erCursorText = (cursor: ErCursor) => `${cursor.ns}.${cursor.build}.${cursor.before}`

// the most entries one Energy Regen page reads, in chunks of ER_CHUNK; a page that reaches it returns a cursor
const ER_SCAN = 20_000
const ER_CHUNK = 1_000

// the number of the facet's entries in an Energy Regen range under a seq/server filter, from the band counts
export function erTotal(store: BoardStore, rs: number, facet: number, filter: SrFilter, er: ErRange): number {
  const sr = srSql(filter)
  return store.sql.first<{ n: number }>(`SELECT COALESCE(SUM(n), 0) AS n FROM k${rs} WHERE facet = ? AND er >= ? AND er < ?${sr.sql}`,
    facet, er.lo, er.hi, ...sr.binds)!.n
}

// one page of a facet's builds in an Energy Regen range, in rank order from `after`: walks the facet's entries,
// counting each one's rank under the seq/server filter, and collects those in the range until `limit` rows or `scan`
// entries. null while the ruleset's bands are being rebuilt (store.erReady)
export function erPage(store: BoardStore, query: { rs?: number; pick?: FacetPick; filter?: SrFilter; er: ErRange; after: ErCursor | null
  limit: number; scan?: number }): ErPage | 'pending' | null {
  const rs = query.rs ?? store.liveRs
  const info = rs == null ? undefined : store.ruleset(rs)
  if (!info) return null
  if (!store.entries.erReady(info.rs)) return 'pending'
  const filter = query.filter ?? NO_FILTER
  const before = query.after?.before ?? 0
  const facet = facetOf(info, query.pick ?? { team: null, weapon: null })
  if (facet == null) return { rulesetId: info.id, total: 0, offset: before, rows: [], next: null, searched: 0 }
  const index = store.rank(info.rs)
  const sr = srSql(filter)
  // the walk's position: entries passed, the rank of the last one, and its score
  let passed = 0
  let rank = 0
  let lastQ: number | null = null
  let at: [number, number] | null = null
  if (query.after) {
    const q = query.after.ns === 0 ? 0 : -query.after.ns
    const above = index.rank(facet, filter, q) - 1
    const tied = store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM e${info.rs} WHERE facet = ? AND ns = ? AND build <= ?${sr.sql}`,
      facet, query.after.ns, query.after.build, ...sr.binds)!.n
    passed = above + tied
    rank = above + 1
    lastQ = q
    at = [query.after.ns, query.after.build]
  }
  const scan = query.scan ?? ER_SCAN
  const found: Array<EntryRow & { q: number; rank: number }> = []
  let read = 0
  let end = false
  while (found.length < query.limit && read < scan) {
    // ns >= seeks to the cursor in the key; skip the cursor's own row and its ties
    const past = at ? ' AND ns >= ? AND (ns > ? OR build > ?)' : ''
    const want = Math.min(ER_CHUNK, scan - read)
    const chunk = store.sql.all<EntryRow & { er: number | null }>(`SELECT ns, build, sr, cell, er FROM e${info.rs} WHERE facet = ?${past}${sr.sql}
      ORDER BY ns, build LIMIT ?`, facet, ...(at ? [at[0], at[0], at[1]] : []), ...sr.binds, want)
    let used = 0
    for (const entry of chunk) {
      used += 1
      read += 1
      at = [entry.ns, entry.build]
      const q = entry.ns === 0 ? 0 : -entry.ns
      passed += 1
      if (lastQ == null || q < lastQ) rank = passed
      lastQ = q
      if (entry.er != null && entry.er >= query.er.lo && entry.er < query.er.hi) {
        found.push({ ns: entry.ns, build: entry.build, sr: entry.sr, cell: entry.cell, q, rank })
        if (found.length === query.limit) break
      }
    }
    // a short read that was fully used reached the facet's end
    if (chunk.length < want && used === chunk.length) { end = true; break }
  }
  return {
    rulesetId: info.id, total: erTotal(store, info.rs, facet, filter, query.er), offset: before,
    rows: found.map((entry) => rowOf(store, info, entry)),
    next: end || !at ? null : { ns: at[0], build: at[1], before: before + found.length },
    searched: passed,
  }
}

function rowOf(store: BoardStore, info: RulesetInfo, entry: EntryRow & { q: number; rank: number }): PageRow {
  const build = store.sql.first<{ uid: number; seq: number; drawn_at: number; snap: Uint8Array; card_stats: Uint8Array | null }>(
    `SELECT uid, seq, drawn_at, snap, card_stats FROM builds WHERE id = ?`, entry.build)!
  const snapshot = unpackSnapshot(build.snap)
  const player = store.player(build.uid)
  const cell = info.cells.get(entry.cell)!
  const score = store.scoreOf(info.rs, entry.build, entry.cell)
  const stats = store.sql.first<{ stats: Uint8Array }>(`SELECT stats FROM w${info.rs} WHERE build = ? AND weapon = ?`, entry.build, cell.weaponId)
  return {
    rank: entry.rank, local: entry.build, formId: snapshot.resonator.id, uid: build.uid, name: player?.name ?? null, region: player?.region ?? null,
    hideUid: !!(player && player.flags & 1), masked: !!(player && player.flags & 2), seq: build.seq,
    score: fromQ(entry.q), damage: score?.damage ?? null, dpr: score?.dpr ?? null, drawnAt: build.drawn_at,
    cell: entry.cell, weapon: cell.weaponId, stats: stats?.stats ?? build.card_stats, sets: setsOf(snapshot),
  }
}

// a card's echo sets with the pieces of each, most pieces first
function setsOf(snapshot: BuildSnapshot): Array<{ id: number; pieces: number }> {
  return Object.entries(countEchoSets(snapshotEchoSets(snapshot))).map(([id, pieces]) => ({ id: Number(id), pieces }))
    .sort((a, b) => b.pieces - a.pieces || a.id - b.id)
}

// a board's size, and the size of each team's and each weapon's board, under a filter
export function counts(store: BoardStore, filter: SrFilter = NO_FILTER, rs = store.liveRs): Counts | null {
  const info = rs == null ? undefined : store.ruleset(rs)
  if (!info) return null
  const index = store.rank(info.rs)
  return {
    rulesetId: info.id,
    total: index.total(0, filter),
    teams: Object.fromEntries([...info.teams].map(([team, facet]) => [team, index.total(facet, filter)])),
    weapons: Object.fromEntries([...info.weapons].map(([weapon, facet]) => [String(weapon), index.total(facet, filter)])),
  }
}

// a listed build's rank and each cell board's size, by cell; unlisted builds have no ranks
export function cellRanks(store: BoardStore, rs: number, local: number): Map<number, { rank: number; total: number }> {
  const info = store.ruleset(rs)
  const job = store.job(rs, local)
  const out = new Map<number, { rank: number; total: number }>()
  if (!info || !job || job.listed_sr == null) return out
  const index = store.rank(rs)
  for (const row of store.scores(rs, local)) {
    if (row.status !== CELL_STATUS.ok || row.q == null) continue
    const facet = info.cells.get(row.cell)!.cellFacet
    out.set(row.cell, { rank: index.rank(facet, NO_FILTER, row.q), total: index.total(facet) })
  }
  return out
}

const STATE_NAMES = namesOf(STATE)
const JOB_NAMES = namesOf(JOB)

// a build's standing on the live ruleset
export function standing(store: BoardStore, local: number): Standing | null {
  const build = store.build(local)
  if (!build) return null
  const rs = store.liveRs
  const job = rs == null ? null : store.job(rs, local)
  const index = rs == null ? null : store.rank(rs)
  const listed = job?.listed_sr != null && job.best_q != null
  return {
    local, uid: build.uid, state: STATE_NAMES[build.state], ownerHidden: build.owner_hidden_at != null,
    verified: build.verified === 1, seq: build.seq,
    drawnAt: build.drawn_at, createdAt: build.created_at,
    scoring: job ? JOB_NAMES[job.status] : null,
    bestCell: job?.best_cell ?? null, score: job?.best_q == null ? null : fromQ(job.best_q),
    rank: listed ? index!.rank(0, NO_FILTER, job!.best_q!) : null,
    wouldRank: !build.verified && build.state === STATE.active && job?.best_q != null ? index!.rank(0, NO_FILTER, job.best_q) : null,
    total: index ? index.total(0) : 0,
  }
}

// a player's builds here, each ranked as itself: all of them for the owner, else every build that may be shown
// (shownBuild), ranked or not
export function playerBuilds(store: BoardStore, uid: number, { withHidden = false }: { withHidden?: boolean } = {}): Standing[] {
  const flags = store.player(uid)?.flags ?? 0
  // `+state` makes the planner search builds_player (the player's few builds) and skip builds_state (nearly every
  // build)
  return store.sql.all<BuildRow>(`SELECT * FROM builds WHERE uid = ? AND +state = ${STATE.active}`, uid)
    .filter((build) => withHidden || shownBuild(build, flags))
    .map((build) => standing(store, build.id)!)
}

// at most this many points describe a board's score field
const FIELD_MAX = 480

// a facet's scores from the top down, at most FIELD_MAX evenly spaced by rank: exact on small boards, and from bucket
// counts on large ones, spaced evenly inside the bucket (exact to a bucket's width)
export function field(store: BoardStore, rs: number, facet = 0, filter: SrFilter = NO_FILTER): number[] {
  const index = store.rank(rs)
  const total = index.total(facet, filter)
  if (!total) return []
  if (total <= FIELD_MAX) return entryPage(store, rs, facet, filter, 0, total).map((entry) => fromQ(-entry.ns))
  const bucketCounts = index.counts(facet, filter)
  const out: number[] = []
  let bucket = BUCKETS - 1
  let before = 0
  for (let point = 0; point < FIELD_MAX; point += 1) {
    const offset = Math.round(point * (total - 1) / (FIELD_MAX - 1))
    while (before + bucketCounts[bucket] <= offset) before += bucketCounts[bucket--]
    const low = bucketLow(bucket)
    const high = bucketHigh(bucket)
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
      // an open-ended edge bucket has no width to interpolate over, so read the entry itself
      out.push(fromQ(-entryPage(store, rs, facet, filter, offset, 1)[0].ns))
      continue
    }
    const n = bucketCounts[bucket]
    out.push(fromQ(high - ((offset - before + 0.5) / n) * (high - low)))
  }
  return out
}

// at most this many builds sample a board's stats
const SAMPLE_MAX = 240
// how far into its bucket a sampled entry is read, which limits a sample to SAMPLE_MAX short index reads; past it the
// bucket's entry is used, whose score is within the bucket's width
const SAMPLE_SKIP = 64

// builds evenly spaced by rank from the top down, at most SAMPLE_MAX, each with its place (0 is the top) and packed
// stats (leaderboard/shared/statsPack.ts) in its listed cell's weapon, or the card's stats before that cell scores. small boards
// are read whole; builds without stats are left out
export function statSample(store: BoardStore, rs: number, facet = 0, filter: SrFilter = NO_FILTER): Array<{ at: number; stats: Uint8Array }> {
  const info = store.ruleset(rs)
  const index = store.rank(rs)
  const total = index.total(facet, filter)
  if (!info || !total) return []
  const picks: Array<{ at: number; entry: EntryRow }> = []
  if (total <= SAMPLE_MAX) {
    entryPage(store, rs, facet, filter, 0, total).forEach((entry, at) => picks.push({ at, entry }))
  } else {
    const sr = srSql(filter)
    for (let point = 0; point < SAMPLE_MAX; point += 1) {
      const at = Math.round(point * (total - 1) / (SAMPLE_MAX - 1))
      const where = index.locate(facet, filter, at)
      if (!where) continue
      const entry = store.sql.first<EntryRow>(`SELECT ns, build, sr, cell FROM e${rs} WHERE facet = ? AND ns >= ?${sr.sql}
        ORDER BY ns, build LIMIT 1 OFFSET ?`, facet, bucketStartNs(where.bucket), ...sr.binds, Math.min(where.skip, SAMPLE_SKIP))
      if (entry && entry.build !== picks[picks.length - 1]?.entry.build) picks.push({ at, entry })
    }
  }
  const out: Array<{ at: number; stats: Uint8Array }> = []
  for (const { at, entry } of picks) {
    const cell = info.cells.get(entry.cell)
    const stats = cell && store.sql.first<{ stats: Uint8Array }>(`SELECT stats FROM w${rs} WHERE build = ? AND weapon = ?`, entry.build, cell.weaponId)?.stats
      || store.sql.first<{ card_stats: Uint8Array | null }>(`SELECT card_stats FROM builds WHERE id = ?`, entry.build)?.card_stats
    if (stats) out.push({ at, stats })
  }
  return out
}

// the status a build page shows for a job's status
export function scoringStatus(store: BoardStore, local: number): 'scoring' | 'scored' | 'insufficient_data' {
  const rs = store.liveRs
  // a board the live ruleset does not score has no ruleset, and its builds have nothing to score
  if (rs == null) return 'insufficient_data'
  const job = store.job(rs, local)
  if (!job) return 'scoring'
  if (job.status === JOB.scoring) return 'scoring'
  return job.best_cell != null ? 'scored' : 'insufficient_data'
}

export function rowView(store: BoardStore, local: number): RowView | null {
  const base = standing(store, local)
  if (!base) return null
  const build = store.build(local)!
  const rs = store.liveRs
  const info = rs == null ? undefined : store.ruleset(rs)
  const cell = info && base.bestCell != null ? info.cells.get(base.bestCell) ?? null : null
  const score = cell && rs != null ? store.scoreOf(rs, local, cell.cell) : null
  const stats = cell && rs != null
    ? store.sql.first<{ stats: Uint8Array }>(`SELECT stats FROM w${rs} WHERE build = ? AND weapon = ?`, local, cell.weaponId)?.stats ?? null
    : null
  const snapshot = unpackSnapshot(build.snap)
  const before = store.sql.first<{ id: number }>(`SELECT id FROM builds WHERE uid = ? AND +state = ${STATE.active} AND verified >= ?
    AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT 1`, build.uid, build.verified,
  build.created_at, build.created_at, local)
  const previous = before && rs != null ? store.job(rs, before.id)?.best_q ?? null : null
  return {
    local, formId: snapshot.resonator.id, uid: base.uid, state: base.state, ownerHidden: base.ownerHidden, verified: base.verified,
    scoring: base.scoring === 'scoring',
    rank: base.rank, wouldRank: base.wouldRank, total: base.total, score: base.score, damage: score?.damage ?? null, dpr: score?.dpr ?? null, seq: base.seq,
    drawnAt: base.drawnAt, submittedAt: base.createdAt, rulesetId: info?.id ?? null,
    detailId: rs == null ? null : store.details.detailIdOf(rs, local), cellKey: cell?.key ?? null,
    weaponId: snapshot.weapon?.id ?? null, stats: stats ?? build.card_stats, sets: setsOf(snapshot),
    previousScore: previous == null ? null : fromQ(previous),
  }
}

const CELL_STATUS_NAMES = namesOf(CELL_STATUS)

export function buildView(store: BoardStore, local: number): BuildView | null {
  const row = rowView(store, local)
  if (!row) return null
  const build = store.build(local)!
  const rs = store.liveRs
  const info = rs == null ? undefined : store.ruleset(rs)
  const cells: CellView[] = []
  const statsByWeapon: Record<string, Uint8Array> = {}
  if (info && rs != null) {
    const ranks = cellRanks(store, rs, local)
    const scored = new Map(store.scores(rs, local).map((score) => [score.cell, score]))
    for (const cell of info.cells.values()) {
      const score = scored.get(cell.cell)
      cells.push({
        cell: cell.cell, key: cell.key, status: score ? CELL_STATUS_NAMES[score.status] : 'unsupported',
        reason: score ? store.reasonText(score.reason) : 'not_scored_yet',
        score: score?.status === CELL_STATUS.ok && score.q != null ? fromQ(score.q) : null,
        damage: score?.damage ?? null, dpr: score?.dpr ?? null, flags: score?.flags ?? 0,
        rank: ranks.get(cell.cell)?.rank ?? null, total: ranks.get(cell.cell)?.total ?? null,
      })
    }
    for (const entry of store.sql.all<{ weapon: number; stats: Uint8Array }>(`SELECT weapon, stats FROM w${rs} WHERE build = ?`, local)) {
      statsByWeapon[String(entry.weapon)] = entry.stats
    }
  }
  return { row, card: build.card, snap: build.snap, cardStats: build.card_stats, scoringStatus: scoringStatus(store, local), cells, statsByWeapon }
}
