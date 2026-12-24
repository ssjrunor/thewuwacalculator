/*
  Author: Runor Ewhro
  description: checks that background work is bounded per call: each heavy alarm step (BoardDO BACKGROUND) writes at
               most its slice and finishes, a retired ruleset's tables are deleted a slice at a time, step sizes
               follow their measured time, migrations change only structure, and steps on one thread take turns and
               wait for requests (pace.ts).
*/

import { afterEach, describe, expect, it } from 'vitest'
import { BoardStore } from '../../src/leaderboard/board/store.ts'
import { MIGRATIONS, RULESET_MIGRATIONS, rulesetTables } from '../../src/leaderboard/board/schema.ts'
import { heavyStep, heavyWait, HEAVY_GAP_MS, resetPace, serving, StepSizer } from '../../src/leaderboard/board/pace.ts'
import type { SqlLike, SqlValue } from '../../src/platform/shared/sql.ts'
import type { CellResult } from '../../src/leaderboard/shared/board.ts'
import { facts, memoryBoard, rulesetDef, snapOf } from './support.ts'
import { fromQ } from '../../src/leaderboard/shared/score.ts'

// cells in rulesetDef's default ruleset (3 teams x 2 weapons), and a build's entry facets: the board, 3 teams, 2
// weapons and 6 cells
const CELLS = 6
const ENTRIES = 1 + 3 + 2 + CELLS

// a scored board of `builds` builds over half as many players
function scoredBoard(builds: number) {
  const made = memoryBoard()
  const { store } = made
  store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
  let now = 10
  for (let index = 0; index < builds; index += 1) {
    const uid = 500_000_000 + (index % Math.ceil(builds / 2))
    const { placement } = store.builds.place({ uid, player: facts(uid), card: `c${index}`, snap: snapOf(uid, index % 7, index), snapHash: `h${index}`,
      seq: index % 7, drawnAt: now, owner: true, verified: true, now: now++ })
    const job = store.job(1, placement.local)!
    const results: CellResult[] = [...store.ruleset(1)!.cells.values()].map((cell) => ({ rs: 1, local: placement.local, gen: job.gen,
      cell: cell.cell, status: 'ok', score: 50 + ((index * 7 + cell.cell) % 40), damage: 10, dpr: 1, flags: 0, reason: null,
      weapon: cell.weaponId, stats: null, detail: '{}' }))
    store.scoring.recordScores(results, now++)
  }
  store.standings.outboxApplied(store.standings.outbox(100_000).at(-1)?.seq ?? 0)
  return { ...made, now }
}

// the rows a piece of work inserted, updated or deleted
function rowsWritten(sql: SqlLike, work: () => unknown): number {
  const before = sql.first<{ n: number }>(`SELECT total_changes() AS n`)!.n
  work()
  return sql.first<{ n: number }>(`SELECT total_changes() AS n`)!.n - before
}

// runs `step` until it returns nothing left; returns the most rows written by one call and the call count
function steps(sql: SqlLike, step: () => boolean, cap = 10_000) {
  let most = 0
  let calls = 0
  let more = true
  while (more) {
    if (++calls > cap) throw new Error('a background step never finished')
    most = Math.max(most, rowsWritten(sql, () => { more = step() }))
  }
  return { most, calls }
}

afterEach(() => resetPace())

describe('bounded background work', () => {
  it('checks every player\'s standing after a go-live a slice of players per step', () => {
    const { sql, store } = scoredBoard(80)
    sql.run(`INSERT OR REPLACE INTO meta (k, v) VALUES ('standings_from', 0)`)
    const slice = 7
    const run = steps(sql, () => store.standings.standingsSlice(slice))
    expect(run.most).toBeLessThanOrEqual(slice * 3 + 2)
    expect(run.calls).toBe(Math.floor(40 / slice) + 1)
    expect(store.standings.standingsPending()).toBe(false)
  })

  it('rebuilds equal entries in steps of a few staged builds or sorted entries', () => {
    const { sql, store } = scoredBoard(120)
    const before = sql.all(`SELECT facet, ns, build, sr, cell FROM e1 ORDER BY facet, ns, build`)
    const counts = sql.all(`SELECT facet, sr, bucket, n FROM c1 WHERE n > 0 ORDER BY facet, sr, bucket`)
    sql.run(`INSERT OR REPLACE INTO meta (k, v) VALUES ('entries_stale', 0)`)
    const range = 10
    const sort = 25
    const run = steps(sql, () => !store.rebuild.rebuildEntries(1, range, sort))
    // a stage step writes each build's entries and listing, a sort step its entries and counts, plus the job
    expect(run.most).toBeLessThanOrEqual(Math.max(range * (ENTRIES + 1), sort * 2) + 4)
    expect(run.calls).toBeGreaterThan(120 / range)
    expect(sql.all(`SELECT facet, ns, build, sr, cell FROM e1 ORDER BY facet, ns, build`)).toEqual(before)
    expect(sql.all(`SELECT facet, sr, bucket, n FROM c1 WHERE n > 0 ORDER BY facet, sr, bucket`)).toEqual(counts)
  })

  it('writes a rollout\'s entries after its walk, a slice per step, equal to listing each build', () => {
    const { sql, store, now } = scoredBoard(120)
    store.catalog.installRuleset(rulesetDef(2), now)
    while (store.walker.fanOutSlice(2, 50, now).orders.length) { /* every build's job on 2 */ }
    // the same scores as ruleset 1, so the same entries
    for (const { build, gen } of sql.all<{ build: number; gen: number }>(`SELECT build, gen FROM j2 WHERE status = 0`)) {
      store.scoring.recordScores(store.scores(1, build).map((row) => ({ rs: 2, local: build, gen, cell: row.cell, status: 'ok' as const,
        score: fromQ(row.q!), damage: row.damage, dpr: 1, flags: 0, reason: null, weapon: store.ruleset(2)!.cells.get(row.cell)!.weaponId,
        stats: null, detail: '{}' })), now + 1)
    }
    // scoring writes no entries before the walk
    expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM e2`)!.n).toBe(0)
    expect(store.walker.rulesetSettled(2)).toBe(false)
    expect(store.rebuild.endDeferrals()).toEqual([2])
    const range = 10
    const sort = 25
    const run = steps(sql, () => !store.rebuild.rebuildEntries(1, range, sort))
    expect(run.most).toBeLessThanOrEqual(Math.max(range * (ENTRIES + 1), sort * 2) + 6)
    expect(sql.all(`SELECT facet, ns, build, sr, cell FROM e2 ORDER BY facet, ns, build`))
      .toEqual(sql.all(`SELECT facet, ns, build, sr, cell FROM e1 ORDER BY facet, ns, build`))
    expect(sql.all(`SELECT facet, sr, bucket, n FROM c2 WHERE n > 0 ORDER BY facet, sr, bucket`))
      .toEqual(sql.all(`SELECT facet, sr, bucket, n FROM c1 WHERE n > 0 ORDER BY facet, sr, bucket`))
    expect(store.walker.rulesetSettled(2)).toBe(true)
  })

  it('deletes expired timings a slice per step', () => {
    const { sql, store, now } = scoredBoard(4)
    for (let index = 0; index < 35; index += 1) {
      sql.run(`INSERT INTO timings (at, rs, cell, lane, runner, status, ms) VALUES (?, 1, 0, 'bulk', 'node', 0, 5)`, index + 1)
    }
    const later = now + 30 * 86_400_000
    const run = steps(sql, () => store.groups.pruneTimings(later, 10) > 0 && store.groups.timingsToPrune(later))
    // the slice's rows, and the write's version increment
    expect(run.most).toBeLessThanOrEqual(10 + 1)
    expect(run.calls).toBe(4)
    expect(store.groups.timingsToPrune(later)).toBe(false)
  })
})

describe('retiring a ruleset', () => {
  it('renames its tables at go-live and deletes their rows a slice per step until none is left', () => {
    const { sql, store, now } = scoredBoard(40)
    const tables = () => sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '[a-z]1*'
      OR name GLOB 'retired_*' ORDER BY name`).map((row) => row.name)
    store.catalog.installRuleset(rulesetDef(2), now)
    store.catalog.goLive(2, now + 1)
    expect(tables().every((name) => name.startsWith('retired_'))).toBe(true)
    expect(store.catalog.retiring()).toBe(true)
    const slice = 25
    const run = steps(sql, () => { store.catalog.retireSlice(slice); return store.catalog.retiring() })
    expect(run.most).toBeLessThanOrEqual(slice)
    expect(run.calls).toBeGreaterThan(2)
    expect(tables()).toEqual([])
  })
})

describe('measured step sizes', () => {
  it('moves a step toward its target time, at most twice per step, within a tenth and ten times the first size', () => {
    const sizer = new StepSizer()
    expect(sizer.rows('walk', 300)).toBe(300)
    sizer.measured('walk', 300, 300, 50, 200)
    expect(sizer.rows('walk', 300)).toBe(600)
    sizer.measured('walk', 300, 600, 400, 200)
    expect(sizer.rows('walk', 300)).toBe(300)
    // a step under a millisecond leaves the size unchanged
    sizer.measured('walk', 300, 300, 0, 200)
    expect(sizer.rows('walk', 300)).toBe(300)
    for (let step = 0; step < 10; step++) sizer.measured('walk', 300, sizer.rows('walk', 300), 10_000, 200)
    expect(sizer.rows('walk', 300)).toBe(30)
    for (let step = 0; step < 20; step++) sizer.measured('walk', 300, sizer.rows('walk', 300), 1, 200)
    expect(sizer.rows('walk', 300)).toBe(3_000)
  })
})

describe('migrations', () => {
  // the statements a migration may run while a board loads: structure changes, or a meta row for the alarm
  const STRUCTURAL = /^\s*(CREATE|DROP|ALTER)\b|^\s*INSERT INTO meta\b/i

  it('changes only structure, with row work in the alarm\'s background steps', () => {
    const statements = Object.values(MIGRATIONS).flat()
    expect(statements.filter((statement) => !STRUCTURAL.test(statement))).toEqual([])
    // a ruleset migration is code, so the statements it runs on a ruleset's tables are recorded
    const { sql } = memoryBoard()
    for (const statement of rulesetTables(1)) sql.run(statement)
    const ran: string[] = []
    const recording: SqlLike = {
      run: (query: string, ...binds: SqlValue[]) => { ran.push(query); return sql.run(query, ...binds) },
      all: <T,>(query: string, ...binds: SqlValue[]) => sql.all<T>(query, ...binds),
      first: <T,>(query: string, ...binds: SqlValue[]) => sql.first<T>(query, ...binds),
      transaction: (work) => sql.transaction(work),
    }
    for (const migrate of Object.values(RULESET_MIGRATIONS)) migrate(recording, 1)
    expect(ran.filter((statement) => !STRUCTURAL.test(statement))).toEqual([])
  })
})

describe('the thread\'s turns', () => {
  it('runs no heavy step during a request, and frees the thread after one', async () => {
    let ran = 0
    let release!: () => void
    const request = serving(() => new Promise<void>((resolve) => { release = resolve }))
    expect(heavyWait(Date.now())).toBeGreaterThan(0)
    expect(await heavyStep(Date.now(), () => { ran += 1 })).toBeNull()
    release()
    await request
    expect(heavyWait(Date.now())).toBe(0)
    expect(await heavyStep(Date.now(), () => { ran += 1 })).not.toBeNull()
    expect(ran).toBe(1)
    // the next step waits at least the gap
    expect(heavyWait(Date.now())).toBeGreaterThan(HEAVY_GAP_MS - 50)
    expect(await heavyStep(Date.now(), () => { ran += 1 })).toBeNull()
  })

  it('leaves a store usable by later steps when one throws', async () => {
    await expect(heavyStep(Date.now(), () => { throw new Error('step failed') })).rejects.toThrow()
    expect(heavyWait(Date.now())).toBeGreaterThan(0)
    resetPace()
    expect(heavyWait(Date.now())).toBe(0)
    expect(new BoardStore(memoryBoard().sql, 1506).rebuild.entriesStale()).toBe(false)
  })
})
