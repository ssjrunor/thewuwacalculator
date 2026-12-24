/*
  Author: Runor Ewhro
  description: checks the board store under random work against an independent model after every step: entries,
               counts, ranks, totals and pages under every filter, and job progress, also from a new store over the
               same database.
*/

import { describe, expect, it } from 'vitest'
import { bucketOf } from '../../src/leaderboard/shared/score.ts'
import { BoardStore } from '../../src/leaderboard/board/store.ts'
import { counts, erPage, erTotal, page, rankPage } from '../../src/leaderboard/board/reads.ts'
import { srOf } from '../../src/leaderboard/board/rank.ts'
import type { CellResult, JobOrder, SeedBuild, ErCursor, SrFilter } from '../../src/leaderboard/shared/board.ts'
import { SEED_LOCAL_FLOOR } from '../../src/platform/shared/ids.ts'
import type { SqlLike } from '../../src/platform/shared/sql.ts'
import { facts, memoryBoard, random, rulesetDef, snapOf } from './support.ts'
import { unpackSnapshot } from '../../src/leaderboard/shared/snapshotPack.ts'
import { packStats, unpackStats } from '../../src/leaderboard/shared/statsPack.ts'
import { regionKey, type BuildRow, type JobRow, type PlayerRow } from '../../src/leaderboard/board/model.ts'

const SCORES = [50, 50, 50.0001, 75, 100, 100, 100, 120.5, -3, 0, 1e5, -1e5]
// Energy Regen values around the 5% band edges
const ERS = [100, 104.99, 105, 120, 137.5, 150, 200]

const unpackStatsEr = (bytes: Uint8Array | null) => bytes ? unpackStats(bytes).energyRegen : null

// scored stats with an Energy Regen; the rest are fixed
const statsAt = (energyRegen: number) => packStats({ atk: 2000, hp: 10000, def: 1000, energyRegen, critRate: 50, critDmg: 200,
  attributeBonus: 30, basicAttack: 0, heavyAttack: 0, resonanceSkill: 0, resonanceLiberation: 0, critValue: 200 })

interface Expected {
  facet: number
  ns: number
  build: number
  sr: number
  cell: number
  // the Energy Regen band of the stats the row shows: its weapon's scored stats, else the card's, in 5% steps
  er: number
}

const bandOf = (bytes: Uint8Array | null | undefined): number => {
  if (!bytes || bytes.byteLength !== 104) return -1
  return Math.floor(new DataView(bytes.buffer, bytes.byteOffset).getFloat64(3 * 8, true) / 5)
}

// a build's entries on a ruleset, computed from its rows alone
function expectedEntries(store: BoardStore, sql: SqlLike, rs: number): Expected[] {
  const info = store.ruleset(rs)!
  const out: Expected[] = []
  const builds = sql.all<BuildRow>(`SELECT * FROM builds WHERE state = 0 AND owner_hidden_at IS NULL`)
  for (const build of builds) {
    const player = sql.first<PlayerRow>(`SELECT * FROM players WHERE uid = ?`, build.uid)
    if (player && player.flags & 4) continue
    const job = sql.first<JobRow>(`SELECT * FROM j${rs} WHERE build = ?`, build.id)
    if (!job || job.status !== 1) continue
    const ok = store.scores(rs, build.id).filter((row) => row.status === 0 && row.q != null && row.damage != null)
      .map((row) => ({ cell: row.cell, q: row.q!, damage: row.damage!, key: info.cells.get(row.cell)!.key }))
    const best = (rows: typeof ok) => [...rows].sort((a, b) => b.q - a.q || b.damage - a.damage || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))[0]
    // the job's best cell: the best ok cell on the card's weapon when the board scores it, else the best ok cell
    const weapon = Number(unpackSnapshot(build.snap).weapon.id)
    const top = best(ok.filter((row) => info.cells.get(row.cell)!.weaponId === weapon)) ?? best(ok)
    expect(job.best_cell ?? null).toBe(top?.cell ?? null)
    if (!top) continue
    const sr = srOf(build.seq, regionKey(player))
    const erOf = (cell: number) => {
      const scored = sql.first<{ stats: Uint8Array }>(`SELECT stats FROM w${rs} WHERE build = ? AND weapon = ?`, build.id, info.cells.get(cell)!.weaponId)
      return bandOf(scored ? scored.stats : build.card_stats)
    }
    const push = (facet: number, row: { q: number; cell: number }) => out.push({ facet, ns: row.q === 0 ? 0 : -row.q, build: build.id, sr,
      cell: row.cell, er: erOf(row.cell) })
    push(0, top)
    for (const row of ok) push(info.cells.get(row.cell)!.cellFacet, row)
    for (const [, facet] of info.teams) {
      const held = best(ok.filter((row) => info.cells.get(row.cell)!.teamFacet === facet))
      if (held) push(facet, held)
    }
    for (const [, facet] of info.weapons) {
      const held = best(ok.filter((row) => info.cells.get(row.cell)!.weaponFacet === facet))
      if (held) push(facet, held)
    }
  }
  const key = (row: Expected) => [row.facet, row.ns, row.build]
  return out.sort((a, b) => {
    const x = key(a)
    const y = key(b)
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
  })
}

const FILTERS: SrFilter[] = [
  { seq: null, region: null }, { seq: 0, region: null }, { seq: 3, region: null }, { seq: null, region: 1 }, { seq: null, region: 3 },
  { seq: 2, region: 2 }, { seq: 6, region: 5 },
]

const matches = (sr: number, filter: SrFilter) =>
  (filter.seq === null || Math.floor(sr / 8) === filter.seq) && (filter.region === null || sr % 8 === filter.region)

const sameEntry = (a: Expected, b: Expected) => a.facet === b.facet && a.ns === b.ns && a.build === b.build && a.sr === b.sr && a.cell === b.cell
  && a.er === b.er

// Energy Regen ranges in bands, open at either end
const ER_RANGES = [{ lo: 0, hi: Number.MAX_SAFE_INTEGER }, { lo: 21, hi: 25 }, { lo: 24, hi: 30 }, { lo: 30, hi: Number.MAX_SAFE_INTEGER }, { lo: 0, hi: 21 }]

function checkBoard(store: BoardStore, sql: SqlLike, rand: ReturnType<typeof random>, withCold: boolean) {
  // every stored build is active, and a job's done count is its rows
  expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds WHERE state NOT IN (0, 2, 3)`)!.n).toBe(0)
  for (const info of store.activeRulesets()) {
    const rs = info.rs
    expect(sql.all<{ build: number; done: number }>(`SELECT build, done FROM j${rs}`).filter((job) => job.done !== store.scores(rs, job.build).length)).toEqual([])
    // the health tally is the blobs' failed and past-perfect cells
    const defects: Array<{ kind: number; build: number; cell: number; q: number | null }> = []
    for (const { build } of sql.all<{ build: number }>(`SELECT build FROM s${rs} ORDER BY build`)) {
      for (const row of store.scores(rs, build)) {
        if (row.status === 2) defects.push({ kind: 0, build, cell: row.cell, q: null })
        if (row.flags & 2) defects.push({ kind: 1, build, cell: row.cell, q: row.q })
      }
    }
    expect(sql.all(`SELECT kind, build, cell, q FROM x${rs} ORDER BY build, cell, kind`))
      .toEqual(defects.sort((a, b) => a.build - b.build || a.cell - b.cell || a.kind - b.kind))
    // the entries are exactly the listed builds' facets; a rollout's are written after its walk and first rebuild
    const entries = sql.all<Expected>(`SELECT facet, ns, build, sr, cell, er FROM e${rs} ORDER BY facet, ns, build`)
    const expected = expectedEntries(store, sql, rs)
    if (store.rebuild.entriesWaiting(rs)) {
      // before its rebuild swaps in, a rollout's table has only builds listed since, and no unexpected entry
      expect(entries.filter((entry) => !expected.some((want) => sameEntry(want, entry)))).toEqual([])
      continue
    }
    expect(entries).toEqual(expected)
    // the counts are the entries per bucket
    const want = new Map<string, number>()
    for (const entry of entries) {
      const key = `${entry.facet}:${entry.sr}:${bucketOf(-entry.ns)}`
      want.set(key, (want.get(key) ?? 0) + 1)
    }
    const have = new Map(sql.all<{ facet: number; sr: number; bucket: number; n: number }>(`SELECT * FROM c${rs} WHERE n <> 0`)
      .map((row) => [`${row.facet}:${row.sr}:${row.bucket}`, row.n]))
    expect(have).toEqual(want)
    // per Energy Regen band
    const wantEr = new Map<string, number>()
    for (const entry of entries) wantEr.set(`${entry.facet}:${entry.sr}:${entry.er}`, (wantEr.get(`${entry.facet}:${entry.sr}:${entry.er}`) ?? 0) + 1)
    const haveEr = new Map(sql.all<{ facet: number; sr: number; er: number; n: number }>(`SELECT * FROM k${rs} WHERE n <> 0`)
      .map((row) => [`${row.facet}:${row.sr}:${row.er}`, row.n]))
    expect(haveEr).toEqual(wantEr)
    // ranks, totals and pages under every filter, with and without cached counts
    const facets = [...new Set(entries.map((entry) => entry.facet)), 0, 999]
    for (const board of withCold ? [store, new BoardStore(sql, store.resonator)] : [store]) {
      const index = board.rank(rs)
      for (const facet of facets) {
        for (const filter of FILTERS) {
          const rows = entries.filter((entry) => entry.facet === facet && matches(entry.sr, filter))
          expect(index.total(facet, filter)).toBe(rows.length)
          // RANK(): one more than the rows scoring higher
          for (const row of rows) expect(index.rank(facet, filter, -row.ns)).toBe(1 + rows.filter((other) => other.ns < row.ns).length)
          if (facet !== 0) continue
          const offset = rows.length ? rand.int(rows.length + 1) : 0
          const limit = 1 + rand.int(5)
          const got = page(board, { rs, filter, offset, limit })!
          expect(got.total).toBe(rows.length)
          const slice = rows.slice(offset, offset + limit)
          expect(got.rows.map((row) => [row.local, row.rank])).toEqual(slice.map((row) => [row.build, 1 + rows.filter((other) => other.ns < row.ns).length]))
          // an Energy Regen range: its total, and its rows with their ranks under the filter, read through small pages and a
          // small scan budget to exercise cursors and partial pages
          const er = rand.pick(ER_RANGES)
          const inRange = rows.filter((row) => row.er >= er.lo && row.er < er.hi)
          expect(erTotal(board, rs, facet, filter, er)).toBe(inRange.length)
          const walked: Array<[number, number]> = []
          let after: ErCursor | null = null
          for (let read = 0; read < 200; read += 1) {
            const part = erPage(board, { rs, filter, er, after, limit: 1 + rand.int(3), scan: 1 + rand.int(4) })
            if (!part || part === 'pending') throw new Error('no Energy Regen page')
            expect(part.total).toBe(inRange.length)
            expect(part.offset).toBe(walked.length)
            walked.push(...part.rows.map((row): [number, number] => [row.local, row.rank]))
            if (!part.next) break
            after = part.next
          }
          expect(walked).toEqual(inRange.map((row) => [row.build, 1 + rows.filter((other) => other.ns < row.ns).length]))
        }
      }
      const shown = counts(board, FILTERS[0], rs)!
      for (const [team, facet] of info.teams) expect(shown.teams[team]).toBe(entries.filter((entry) => entry.facet === facet).length)
    }
  }
}

describe('board store', () => {
  it('ranks a page as RANK() does', () => {
    const rows = [100, 90, 90, 90, 80].map((q) => ({ q }))
    expect(rankPage(rows, 3, 2).map((row) => row.rank)).toEqual([2, 5, 5, 5, 8])
  })

  it('rebuilds the entries of a board without Energy Regen bands, and serves a range afterwards', () => {
    const { store, sql } = memoryBoard()
    store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
    const info = store.ruleset(1)!
    const ers = [100, 112, 118, 131, 160]
    ers.forEach((er, index) => {
      const uid = 500_000_001 + index
      const { placement } = store.builds.place({ uid, player: facts(uid), card: `c${uid}`, snap: snapOf(uid, 0, index), snapHash: `h${uid}`, seq: 0,
        drawnAt: 5, owner: true, verified: true, now: 10 })
      const job = store.job(1, placement.local)!
      store.scoring.recordScores([...info.cells.values()].map((cell) => ({ rs: 1, local: placement.local, gen: job.gen, cell: cell.cell, status: 'ok',
        score: 100 + index, damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: statsAt(er), detail: '{}' })), 11)
    })
    // a board at schema 8: no band column or counts
    sql.run(`ALTER TABLE e1 DROP COLUMN er`)
    sql.run(`DROP TABLE k1`)
    sql.run(`UPDATE meta SET v = 8 WHERE k = 'schema'`)

    const upgraded = new BoardStore(sql, store.resonator)
    const range = { lo: 22, hi: 27 }
    expect(upgraded.rebuild.entriesStale()).toBe(true)
    expect(erPage(upgraded, { er: range, after: null, limit: 10 })).toBe('pending')
    // unfiltered pages read the old entries during the rebuild
    expect(page(upgraded, { offset: 0, limit: 10 })!.rows).toHaveLength(ers.length)
    while (!upgraded.rebuild.rebuildEntries(1, 2, 3)) { /* a slice at a time */ }
    const got = erPage(upgraded, { er: range, after: null, limit: 10 })
    if (!got || got === 'pending') throw new Error('no Energy Regen page')
    // 112, 118 and 131 are in [110, 135), with their board ranks unchanged (scores rise with the list, so 160 is #1)
    expect(got.rows.map((row) => [row.rank, unpackStatsEr(row.stats)])).toEqual([[2, 131], [3, 118], [4, 112]])
    expect(got.total).toBe(3)
    expect(got.next).toBeNull()
    expect(got.searched).toBe(ers.length)
  })

  it('matches entries, counts, ranks and pages to the model under random work', () => {
    // rollouts whose entries were written after their walk finished, counted over every seed
    let deferralsEnded = 0
    for (let seed = 1; seed <= 6; seed += 1) {
      const rand = random(seed * 7919)
      const { store, sql } = memoryBoard()
      let now = 1_000
      store.catalog.installRuleset(rulesetDef(1), now, { live: true })
      let nextRs = 2
      let rebuilt = 0
      const uids = Array.from({ length: 14 }, (_, index) => 500_000_000 + index * 7)
      const vers = new Map<number, number>()
      const playerOf = (uid: number) => facts(uid, { ver: vers.get(uid) ?? 1 })

      for (let step = 0; step < 260; step += 1) {
        now += 1 + rand.int(5)
        const roll = rand.next()
        const builds = sql.all<BuildRow>(`SELECT * FROM builds`)
        const some = builds.length ? rand.pick(builds) : null
        if (roll < 0.25 || !some) {
          const uid = rand.pick(uids)
          const seq = rand.int(7)
          const salt = rand.int(3)
          store.builds.place({ uid, player: playerOf(uid), card: `c-${uid}-${seq}-${salt}`, snap: snapOf(uid, seq, salt), snapHash: `h${uid}:${seq}:${salt}`,
            seq, drawnAt: now - rand.int(100), owner: rand.next() < 0.5, verified: true, now })
          // one random draw without use, so each seed runs the same work and reaches every part of the board
          rand.next()
        } else if (roll < 0.62) {
          // score some open cells of an open job, sometimes repeating a cell or sending a stale generation
          for (const info of store.activeRulesets()) {
            const open = sql.all<JobRow>(`SELECT * FROM j${info.rs} WHERE status = 0`)
            if (!open.length) continue
            const job = rand.pick(open)
            const results: CellResult[] = []
            for (const cell of info.cells.values()) {
              if (rand.next() < 0.4) continue
              const ok = rand.next() < 0.85
              results.push({ rs: info.rs, local: job.build, gen: rand.next() < 0.05 ? job.gen - 1 : job.gen, cell: cell.cell,
                status: ok ? 'ok' : rand.pick(['unsupported', 'error'] as const), score: ok ? rand.pick(SCORES) : null,
                damage: ok ? rand.pick([1000, 1000, 2000]) : null, dpr: ok ? 10 : null, flags: 0, reason: ok ? null : 'no_refs',
                weapon: cell.weaponId, stats: ok && rand.next() < 0.7 ? statsAt(rand.pick(ERS)) : null, detail: ok ? '{"c":1}' : null })
            }
            store.scoring.recordScores(results, now)
          }
        } else if (roll < 0.68) {
          store.builds.setOwnerHidden(some.id, some.uid, some.owner_hidden_at == null, now)
        } else if (roll < 0.72) {
          store.builds.endBuild(some.id, rand.pick(['deleted', 'hidden'] as const), 'test', now)
        } else if (roll < 0.75) {
          store.builds.restoreBuild(some.id, 'test', now)
        } else if (roll < 0.82) {
          const uid = rand.pick(uids)
          const ver = (vers.get(uid) ?? 1) + 1
          vers.set(uid, ver)
          store.builds.syncPlayer(facts(uid, { ver, hideUid: rand.next() < 0.3, masked: rand.next() < 0.2, unlisted: rand.next() < 0.15,
            region: rand.pick([5, 6, 7, 8, 9, null]) }))
        } else if (roll < 0.87) {
          const info = rand.pick(store.activeRulesets())
          store.jobs.restartJob(info.rs, some.id, 'bulk', now)
        } else if (roll < 0.9) {
          const info = rand.pick(store.activeRulesets())
          const job = store.job(info.rs, some.id)
          if (job) store.jobs.failJob(info.rs, some.id, job.gen, now)
        } else if (roll < 0.93) {
          // roll out a ruleset, then activate it next time (or cancel one)
          const rolling = store.activeRulesets().find((info) => info.rs !== store.liveRs)
          if (!rolling) {
            store.catalog.installRuleset(rulesetDef(nextRs++, rand.next() < 0.5 ? {} : { teams: ['b', 'd'], weapons: [21010012] }), now)
            // create the stored builds' jobs, as the rollout slices do, by placing them again
            for (const build of sql.all<BuildRow>(`SELECT * FROM builds WHERE state = 0`)) {
              store.builds.place({ uid: build.uid, player: playerOf(build.uid), card: build.card, snap: build.snap, snapHash: build.snap_h, seq: build.seq,
                drawnAt: build.drawn_at, owner: false, verified: true, now })
            }
          } else if (rand.next() < 0.75) store.catalog.goLive(rolling.rs, now)
          else store.catalog.cancelRuleset(rolling.rs, now)
        } else if (roll < 0.97) {
          // advance the rollout's walk; after it, its entries are written (deferral ended, rebuilt in slices)
          const rolling = store.activeRulesets().find((info) => info.rs !== store.liveRs)
          if (rolling) {
            store.walker.fanOutSlice(rolling.rs, 1 + rand.int(rand.next() < 0.5 ? 30 : 1000), now)
            // usually finish every open job, which completes the walk
            if (rand.next() < 0.7) {
              for (const job of sql.all<JobRow>(`SELECT * FROM j${rolling.rs} WHERE status = 0`)) {
                store.scoring.recordScores([...rolling.cells.values()].map((cell): CellResult => ({ rs: rolling.rs, local: job.build, gen: job.gen,
                  cell: cell.cell, status: 'ok', score: rand.pick(SCORES), damage: 1000, dpr: 10, flags: 0, reason: null, weapon: cell.weaponId,
                  stats: null, detail: '{"c":1}' })), now)
              }
            }
            if (store.rebuild.endDeferrals().length) deferralsEnded += 1
          }
        }
        // entries rewritten in key order match the ones list() wrote; the rebuild runs one slice per step (3 builds staged, 2
        // entries sorted, often leaving a facet half copied) with other work between slices
        if (step % 37 === 20 && !store.rebuild.rebuilding()) sql.run(`INSERT OR REPLACE INTO meta (k, v) VALUES ('entries_stale', 0)`)
        if (store.rebuild.entriesStale() && store.rebuild.rebuildEntries(0, 3, 2)) rebuilt += 1
        checkBoard(store, sql, rand, step % 13 === 0)
      }
      // the workload covered every part of the board, including finished rebuilds
      expect(rebuilt).toBeGreaterThan(0)
      expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM rulesets WHERE state = 2`)!.n).toBeGreaterThan(0)
      expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds WHERE state = 0`)!.n).toBeGreaterThan(0)
    }
    expect(deferralsEnded).toBeGreaterThan(2)
  }, 120_000)
  it('seeds written builds onto the board and purges them whole, without changing the real ones', () => {
    const rand = random(4242)
    const { store, sql } = memoryBoard()
    store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
    const info = store.ruleset(1)!
    // two real players, scored
    const real = [500_000_001, 600_000_002].map((uid, index) => {
      const { placement } = store.builds.place({ uid, player: facts(uid), card: `c${uid}`, snap: snapOf(uid, 0, index), snapHash: `h${uid}`, seq: 0,
        drawnAt: 5, owner: true, verified: true, now: 10 })
      const job = store.job(1, placement.local)!
      store.scoring.recordScores([...info.cells.values()].map((cell) => ({ rs: 1, local: placement.local, gen: job.gen, cell: cell.cell, status: 'ok',
        score: 120 + index - cell.cell, damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: '{}' })), 11)
      return placement.local
    })
    const before = sql.all(`SELECT * FROM e1 ORDER BY facet, ns, build`)
    const range: [number, number] = [SEED_LOCAL_FLOOR + 100, SEED_LOCAL_FLOOR + 10_000]
    let local = range[0]
    const seedPlayers = Array.from({ length: 60 }, (_, index) => facts(1_000 + index, { region: 5 + (index % 5), hideUid: index % 7 === 0,
      unlisted: index % 11 === 0 }))
    const chunk = (players: typeof seedPlayers) => {
      const builds: SeedBuild[] = []
      for (const player of players) {
        for (let card = 0; card < 1 + (player.uid % 3 === 0 ? 1 : 0); card += 1) {
          const seq = rand.int(7)
          builds.push({ local: local++, uid: player.uid, seq, card: 'seed', snap: snapOf(player.uid, seq, card), snapHash: `s${player.uid}-${card}`,
            drawnAt: 20, at: 30 + card, stats: card ? null : new Uint8Array([1, 2, 3]),
            scores: [...info.cells.values()].filter(() => rand.next() < 0.9).map((cell) => ({ key: cell.key,
              score: rand.pick([80, 95.5, 95.5, 110, 121, 130]), damage: rand.pick([900, 1000]), dpr: 4 })) })
        }
      }
      return builds
    }
    const first = chunk(seedPlayers.slice(0, 30))
    const placed = store.seeds.seed({ range, players: seedPlayers.slice(0, 30), builds: first, now: 40 })
    expect(placed.inserted).toBe(first.length)
    // a chunk sent again has no effect
    expect(store.seeds.seed({ range, players: seedPlayers.slice(0, 30), builds: first, now: 41 }).inserted).toBe(0)
    store.seeds.seed({ range, players: seedPlayers.slice(30), builds: chunk(seedPlayers.slice(30)), now: 42 })
    // written seeds have entries once the batch is done
    expect(store.rebuild.entriesStaleSince()).toBe(42)
    expect(sql.all(`SELECT * FROM e1 ORDER BY facet, ns, build`)).toEqual(before)
    store.rebuild.rebuildEntries()
    expect(store.rebuild.entriesStale()).toBe(false)
    checkBoard(store, sql, rand, true)
    // every build of each seeded player is ranked as itself, and D1 receives their best
    const players = new Map(placed.players.map((row) => [row.uid, row]))
    for (const player of seedPlayers.slice(0, 30)) {
      const row = players.get(player.uid)!
      expect(row.standing).toBe(first.filter((build) => build.uid === player.uid).length)
      expect(row.listed == null).toBe(player.unlisted)
    }
    expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds WHERE state = 0 AND id >= ?`, range[0])!.n).toBe(local - range[0])
    expect(store.details.stagedDetail(1, first[0].local).size).toBe(0)
    expect(store.details.pendingDetail().filter((job) => job.local >= range[0])).toEqual([])
    // a page reads them like any other build
    expect(page(store, { rs: 1, filter: { seq: null, region: null }, offset: 0, limit: 5 })!.total).toBeGreaterThan(50)

    const purged = store.seeds.purgeSeeds(range, [1_000, 1_059])
    expect(purged.builds).toBe(local - range[0])
    expect(purged.players).toBe(60)
    expect(purged.detail).toEqual([])
    expect(sql.all(`SELECT * FROM e1 ORDER BY facet, ns, build`)).toEqual(before)
    expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds`)!.n).toBe(2)
    expect(real.map((id) => store.build(id)!.state)).toEqual([0, 0])
    checkBoard(store, sql, rand, true)
    // the swapped tables have their keys and indexes
    expect(sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'builds' ORDER BY name`).map((row) => row.name))
      .toEqual(['builds_card', 'builds_player', 'builds_state'])
    expect(() => store.builds.place({ uid: 500_000_001, player: facts(500_000_001), card: 'x', snap: snapOf(500_000_001, 1, 9), snapHash: 'hx', seq: 1,
      drawnAt: 50, owner: true, verified: true, now: 50 })).not.toThrow()
  })

  it('copies written seeds into a rollout, and scores only the real builds', () => {
    const rand = random(919)
    const { store, sql } = memoryBoard()
    store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
    const info = store.ruleset(1)!
    const real = [500_000_001, 600_000_002].map((uid, index) => {
      const { placement } = store.builds.place({ uid, player: facts(uid), card: `c${uid}`, snap: snapOf(uid, 0, index), snapHash: `h${uid}`, seq: 0,
        drawnAt: 5, owner: true, verified: true, now: 10 })
      const job = store.job(1, placement.local)!
      store.scoring.recordScores([...info.cells.values()].map((cell) => ({ rs: 1, local: placement.local, gen: job.gen, cell: cell.cell, status: 'ok',
        score: 120 + index - cell.cell, damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: '{}' })), 11)
      return placement.local
    })
    const range: [number, number] = [SEED_LOCAL_FLOOR, SEED_LOCAL_FLOOR + 10_000]
    const players = Array.from({ length: 40 }, (_, index) => facts(1_000 + index, { unlisted: index % 9 === 0 }))
    const seeds: SeedBuild[] = players.flatMap((player, index) => [0, 1].map((card) => ({ local: range[0] + index * 2 + card, uid: player.uid,
      seq: rand.int(7), card: 'seed', snap: snapOf(player.uid, 0, card), snapHash: `s${player.uid}-${card}`, drawnAt: 20, at: 30,
      stats: card ? null : new Uint8Array([1, 2, 3]),
      scores: [...info.cells.values()].filter(() => rand.next() < 0.8).map((cell) => ({ key: cell.key, score: rand.pick([80, 95.5, 110, 130]),
        damage: rand.pick([900, 1000]), dpr: 4 })) })))
    store.seeds.seed({ range, players, builds: seeds, now: 40 })
    store.rebuild.rebuildEntries()

    // ruleset 2 drops one scenario and adds one; a seed retains the scores of scenarios in both
    const def = rulesetDef(2, { teams: ['a', 'b', 'd'] })
    store.catalog.installRuleset(def, 50)
    const orders: JobOrder[] = []
    for (;;) {
      const slice = store.walker.fanOutSlice(2, 300, 51)
      orders.push(...slice.orders)
      if (slice.done) break
    }
    // only the real builds are sent to the scorer
    expect(orders.filter((order) => order.rs === 2).map((order) => order.local).sort()).toEqual([...real].sort())
    const next = store.ruleset(2)!
    for (const seed of seeds) {
      const job = store.job(2, seed.local)!
      const kept = store.scores(1, seed.local).filter((row) => [...next.cells.values()].some((cell) => cell.key === info.cells.get(row.cell)!.key))
      expect(store.scores(2, seed.local).map((row) => [next.cells.get(row.cell)!.key, row.q, row.damage]).sort())
        .toEqual(kept.map((row) => [info.cells.get(row.cell)!.key, row.q, row.damage]).sort())
      expect([job.status, job.detail_at, job.done]).toEqual([kept.length ? 1 : 2, 0, kept.length])
    }
    for (const local of real) {
      const job = store.job(2, local)!
      store.scoring.recordScores([...next.cells.values()].map((cell) => ({ rs: 2, local, gen: job.gen, cell: cell.cell, status: 'ok' as const,
        score: 100, damage: 10, dpr: 1, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: '{}' })), 60)
    }
    expect(store.rebuild.endDeferrals()).toEqual([2])
    store.rebuild.rebuildEntries()
    expect(store.walker.rulesetSettled(2)).toBe(true)
    store.catalog.goLive(2, 70)
    checkBoard(store, sql, rand, true)
    expect(page(store, { rs: 2, filter: { seq: null, region: null }, offset: 0, limit: 5 })!.total).toBeGreaterThan(60)
  })

  it('seeds builds for the scorer as uploads, and purges a small batch in place', () => {
    const rand = random(77)
    const { store, sql } = memoryBoard()
    store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
    for (let index = 0; index < 30; index += 1) {
      const uid = 500_000_000 + index
      store.builds.place({ uid, player: facts(uid), card: `c${uid}`, snap: snapOf(uid, 0, index), snapHash: `h${uid}`, seq: 0, drawnAt: 5, owner: true, verified: true, now: 10 })
    }
    const range: [number, number] = [SEED_LOCAL_FLOOR, SEED_LOCAL_FLOOR + 9]
    const builds: SeedBuild[] = [0, 1, 2].map((index) => ({ local: range[0] + index, uid: 7, seq: 0, card: 'seed', snap: snapOf(7, 0, index),
      snapHash: `s7-${index}`, drawnAt: 20, at: 30 - index, scores: null, stats: null }))
    const placed = store.seeds.seed({ range, players: [facts(7)], builds, now: 40 })
    // without jobs yet: a fill walk over the batch creates each job on the bulk lane, including past the 30 uploads
    // before it
    expect(placed.orders).toEqual([])
    expect(store.walker.walks('fill')).toEqual({ 1: range[0] - 1 })
    expect(store.walker.walkSlice('fill', 1, 10, 40).map((order) => [order.local, order.lane])).toEqual(builds.map((build) => [build.local, 'bulk']))
    expect(store.walker.walks('fill')).toEqual({})
    // every card is stored, and ranked as itself once scored
    expect(builds.map((build) => store.build(build.local)!.state)).toEqual([0, 0, 0])
    // purge a stale chunk before the rebuild: the purge writes the entries itself
    const stale = store.seeds.seed({ range, players: [facts(8)], builds: [{ ...builds[0], local: range[0] + 5, uid: 8, snapHash: 's8', scores: [{ key: store.ruleset(1)!.cells.get(0)!.key,
      score: 99, damage: 1, dpr: 1 }] }], now: 41 })
    expect(stale.inserted).toBe(1)
    const purged = store.seeds.purgeSeeds(range, [7, 8])
    expect([purged.builds, purged.players]).toEqual([4, 2])
    // a purge leaves a stale board stale, and the rebuild clears it
    expect(store.rebuild.entriesStale()).toBe(true)
    store.rebuild.rebuildEntries()
    expect(store.rebuild.entriesStale()).toBe(false)
    expect(sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM j1`)!.n).toBe(30)
    checkBoard(store, sql, rand, true)
  })
})
