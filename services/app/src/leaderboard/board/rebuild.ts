/*
  Author: Runor Ewhro
  description: rebuilds a ruleset's entries in bounded steps: staged by range into new tables, sorted, and swapped in
               with new counts, after a rollout's walk or a bulk change (seeds, purges).
*/

import { BUCKET_SHIFT, bucketOf, BUCKETS, Q_OFFSET } from '../shared/score.ts'
import { rulesetTables } from './schema.ts'
import { nsOf, srOf } from './rank.ts'
import { readScores } from './scorePack.ts'
import type { BoardStore } from './store.ts'
import { entriesOf, erBand, type FacetEntry, JOB, regionKey, shownBuild, SORT_ROWS } from './model.ts'

// builds staged per range while the entries are rebuilt
const REBUILD_BUILDS = 20_000

export class EntryRebuild {
  constructor(private readonly board: BoardStore) {}

  // whether written seeds are waiting for their entries (seed)
  entriesStale(): boolean {
    return this.board.meta<number>('entries_stale') != null
  }

  // when a seed last left the entries stale, or null
  entriesStaleSince(): number | null {
    return this.board.meta<number>('entries_stale')
  }

  // rewrites every ruleset's entries and counts from the listed builds' scores in one transaction per call, `steps`
  // steps each; the budget counts work because workerd's clock does not advance during synchronous sql. returns
  // whether it is done; reads use the old entries until the swap stage: one range of `rangeSize` builds of the job
  // table, whose entries (entriesOf's rules, in sql) go to a staging table keyed (facet, build) sort: `sortRows`
  // staged rows of a facet in rank order into a new entries table, with their counts mirrorEntry applies lists and
  // unlists during the rebuild to the rows already written
  rebuildEntries(steps = Infinity, rangeSize = REBUILD_BUILDS, sortRows = SORT_ROWS): boolean {
    if (!this.entriesStale()) return true
    let done = false
    // readers see a rebuild only of the live ruleset's entries
    const pending = this.rebuildJob()
    const touching = pending ? [pending.rs, ...pending.rest] : this.staleRulesets() ?? [...this.board.rulesets.keys()]
    const stage = this.board.live == null || !touching.includes(this.board.live)
    this.board.write(() => {
      let job = this.rebuildJob() ?? this.beginRebuild(this.staleRulesets() ?? [...this.board.rulesets.keys()])
      let taken = 0
      const spent = () => taken > 0 && taken >= steps
      while (job) {
        if (!this.board.rulesets.has(job.rs)) {
          this.dropRebuildTables(job.rs)
          job = this.beginRebuild(job.rest)
          continue
        }
        if (job.phase === 'stage') {
          while (job.from != null && !spent()) {
            job.from = this.stageEntries(job.rs, job.from, rangeSize)
            taken += 1
          }
          if (job.from != null) break
          job.phase = 'sort'
        }
        while (job.facets.length && !spent()) {
          // one step copies up to sortRows entries, across facets
          let budget = sortRows
          while (job.facets.length && budget > 0) {
            const { done, rows } = this.sortSlice(job, budget)
            budget -= Math.max(1, rows)
            if (done) {
              job.facets.shift()
              job.at = null
            }
          }
          taken += 1
        }
        if (job.facets.length) break
        this.swapEntries(job.rs)
        this.setUnlisted(this.unlistedRulesets().filter((other) => other !== job!.rs))
        job = this.beginRebuild(job.rest)
      }
      if (job) this.setRebuildJob(job)
      else {
        this.setRebuildJob(null)
        this.board.setMeta('entries_stale', null)
        this.board.setMeta('entries_stale_rs', null)
        done = true
      }
    }, { stage })
    return done
  }

  // a completed seed batch skips the quiet window
  hurryEntries(): void {
    if (this.entriesStale()) this.board.atomic(() => this.board.setMeta('entries_stale', 0))
  }

  // whether an entries rebuild is in progress, which schedules the alarm soon
  rebuilding(): boolean {
    return this.rebuildJob() != null
  }

  // deferred entries: a rolling ruleset has no readers, so the bounded rebuild lists its builds once after the walk
  // reaches every build, writing the index in key order

  // rolling rulesets with deferred entries (meta 'entries_deferred')
  deferredRulesets(): number[] {
    const text = this.board.meta<string>('entries_deferred')
    return text ? (JSON.parse(text) as number[]).filter((rs) => this.board.rulesets.has(rs)) : []
  }

  isDeferred(rs: number): boolean {
    return this.board.meta<string>('entries_deferred') != null && this.deferredRulesets().includes(rs)
  }

  // rulesets whose deferral ended and whose rebuild is unfinished (meta 'entries_unlisted')
  unlistedRulesets(): number[] {
    const text = this.board.meta<string>('entries_unlisted')
    return text ? (JSON.parse(text) as number[]).filter((rs) => this.board.rulesets.has(rs)) : []
  }

  private setUnlisted(rulesets: number[]): void {
    this.board.setMeta('entries_unlisted', rulesets.length ? JSON.stringify(rulesets) : null)
  }

  // whether a ruleset's entries table is missing listed builds: deferred, or its first rebuild unfinished
  entriesWaiting(rs: number): boolean {
    return this.isDeferred(rs) || this.unlistedRulesets().includes(rs)
  }

  // the rulesets a stale board rebuilds (meta 'entries_stale_rs'); null for every one
  private staleRulesets(): number[] | null {
    const text = this.board.meta<string>('entries_stale_rs')
    return text ? (JSON.parse(text) as number[]).filter((rs) => this.board.rulesets.has(rs)) : null
  }

  // marks entries for a rebuild: every ruleset's, or the named rulesets' added to those already stale and to a rebuild
  // in progress
  markStale(rulesets: number[] | 'all', at: number): void {
    const wasStale = this.entriesStale()
    const known = wasStale ? this.staleRulesets() : []
    if (rulesets === 'all' || (wasStale && known == null)) this.board.setMeta('entries_stale_rs', null)
    else this.board.setMeta('entries_stale_rs', JSON.stringify([...new Set([...known ?? [], ...rulesets])]))
    // marking every ruleset stale resets the time, which extends a seed batch's quiet window; marking a few sets it only
    // when unset
    if (!wasStale || rulesets === 'all') this.board.setMeta('entries_stale', at)
    // a rebuild in progress continues with the newly marked rulesets after its own
    const job = this.rebuildJob()
    if (job && rulesets !== 'all') {
      for (const rs of rulesets) if (job.rs !== rs && !job.rest.includes(rs)) job.rest.push(rs)
      this.setRebuildJob(job)
    }
  }

  // whether a ruleset's entries are incomplete: deferred, or waiting for a rebuild
  entriesPending(rs: number): boolean {
    if (this.entriesWaiting(rs)) return true
    if (!this.entriesStale()) return false
    const stale = this.staleRulesets()
    return stale == null || stale.includes(rs)
  }

  // rolling rulesets with a finished walk and deferred entries
  deferralsDue(): number[] {
    return this.deferredRulesets().filter((rs) => this.board.walker.walked(rs))
  }

  // list each finished walk's ruleset by rebuilding its entries, a bounded step per alarm (rebuildEntries)
  endDeferrals(): number[] {
    return this.board.write(() => {
      const due = this.deferralsDue()
      if (due.length) this.endDeferral(due)
      return due
    }, { stage: (due) => !due.includes(this.board.live ?? -1) })
  }

  // rulesets listed from this point, whose entries a rebuild writes; they wait until it swaps in
  endDeferral(rulesets: number[]): void {
    this.board.setMeta('entries_deferred', JSON.stringify(this.deferredRulesets().filter((rs) => !rulesets.includes(rs))))
    this.setUnlisted([...new Set([...this.unlistedRulesets(), ...rulesets])])
    this.markStale(rulesets, 0)
  }

  rebuildCache: EntriesRebuild | null | undefined

  rebuildJob(): EntriesRebuild | null {
    if (this.rebuildCache === undefined) {
      const text = this.board.meta<string>('entries_rebuild')
      this.rebuildCache = text ? JSON.parse(text) as EntriesRebuild : null
    }
    return this.rebuildCache
  }

  private setRebuildJob(job: EntriesRebuild | null): void {
    this.board.setMeta('entries_rebuild', job ? JSON.stringify(job) : null)
    this.rebuildCache = job
  }

  // the first of `rulesets` to rebuild, with its new tables made; null when none is left
  private beginRebuild(rulesets: number[]): EntriesRebuild | null {
    const deferred = this.deferredRulesets()
    const [rs, ...rest] = rulesets.filter((candidate) => this.board.rulesets.has(candidate) && !deferred.includes(candidate))
    if (rs == null) return null
    this.dropRebuildTables(rs)
    for (const name of ['e', 'c', 'k']) {
      const table = `${name}${rs}`
      const create = rulesetTables(rs).find((statement) => statement.includes(`TABLE IF NOT EXISTS ${table} `))!
      this.board.sql.run(create.replace(`${table} `, `${table}_new `))
    }
    this.board.sql.run(`CREATE TABLE e${rs}_stage (facet INTEGER NOT NULL, build INTEGER NOT NULL, ns INTEGER NOT NULL, sr INTEGER NOT NULL,
      cell INTEGER NOT NULL, er INTEGER NOT NULL, PRIMARY KEY (facet, build)) WITHOUT ROWID`)
    // the next step sorts each facet in rank order, a slice at a time
    this.board.sql.run(`CREATE INDEX e${rs}_stage_rank ON e${rs}_stage (facet, ns, build)`)
    const info = this.board.rulesets.get(rs)!
    const facets = [...new Set([0, ...[...info.cells.values()].flatMap((cell) => [cell.teamFacet, cell.weaponFacet, cell.cellFacet])])].sort((a, b) => a - b)
    const first = this.board.sql.first<{ build: number | null }>(`SELECT MIN(build) AS build FROM j${rs}`)
    const job: EntriesRebuild = { rs, phase: 'stage', from: first?.build ?? null, facets, at: null, rest }
    this.setRebuildJob(job)
    return job
  }

  private dropRebuildTables(rs: number): void {
    for (const table of [`e${rs}_new`, `c${rs}_new`, `k${rs}_new`, `e${rs}_stage`]) this.board.sql.run(`DROP TABLE IF EXISTS ${table}`)
  }

  // stop a rebuild in progress and drop its tables; the entries are still marked stale, so the rebuild restarts from
  // the beginning
  abandonRebuild(): void {
    const job = this.rebuildJob()
    if (!job) return
    this.dropRebuildTables(job.rs)
    this.setRebuildJob(null)
  }

  // stage the entries of one range of the job table from `from`; returns the next range's start, or null after the last
  private stageEntries(rs: number, from: number, size: number): number | null {
    const next = this.board.sql.first<{ build: number }>(`SELECT build FROM j${rs} WHERE build >= ? ORDER BY build LIMIT 1 OFFSET ?`,
      from, size)?.build ?? null
    const to = next == null ? Number.MAX_SAFE_INTEGER : next - 1
    const info = this.board.rulesets.get(rs)!
    // compute each scored build's listing as list() does, and rewrite listed_sr where it differs
    const scored = this.board.sql.all<{ build: number; best_cell: number; best_q: number; listed_sr: number | null; state: number; seq: number
      verified: number; owner_hidden_at: number | null; region: number | null; flags: number | null; cells: Uint8Array | null
      card_stats: Uint8Array | null }>(`SELECT j.build, j.best_cell, j.best_q,
        j.listed_sr, b.state, b.seq, b.verified, b.owner_hidden_at, p.region, p.flags, s.cells, b.card_stats FROM j${rs} j JOIN builds b ON b.id = j.build
        LEFT JOIN players p ON p.uid = b.uid LEFT JOIN s${rs} s ON s.build = j.build
      WHERE j.build BETWEEN ? AND ? AND j.status = ${JOB.scored} AND j.best_cell IS NOT NULL`, from, to)
    // the range's scored stats per weapon, for each entry's Energy Regen band (erBands)
    const weaponBands = new Map<number, Map<number, number>>()
    for (const row of this.board.sql.all<{ build: number; weapon: number; stats: Uint8Array }>(`SELECT build, weapon, stats FROM w${rs}
      WHERE build BETWEEN ? AND ?`, from, to)) {
      let bands = weaponBands.get(row.build)
      if (!bands) weaponBands.set(row.build, (bands = new Map()))
      bands.set(row.weapon, erBand(row.stats))
    }
    const rows: Array<[number, number, number, number, number, number]> = []
    for (const row of scored) {
      const sr = shownBuild(row, row.flags ?? 0) ? srOf(row.seq, regionKey({ region: row.region, flags: row.flags ?? 0 })) : null
      if (sr !== row.listed_sr) this.board.sql.run(`UPDATE j${rs} SET listed_sr = ? WHERE build = ?`, sr, row.build)
      if (sr == null) continue
      const bands = weaponBands.get(row.build)
      const card = erBand(row.card_stats)
      for (const entry of entriesOf(info, readScores(row.cells), row.best_cell, row.best_q)) {
        rows.push([entry.facet, row.build, nsOf(entry.q), sr, entry.cell, bands?.get(info.cells.get(entry.cell)!.weaponId) ?? card])
      }
    }
    // insert in chunks, because one range's entries as a single json text exceed the bound string limit (SQLITE_TOOBIG);
    // rows are in build order, so each chunk follows the last in key order
    for (let at = 0; at < rows.length; at += STAGE_ROWS) {
      this.board.sql.run(`INSERT INTO e${rs}_stage (facet, build, ns, sr, cell, er)
        SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5 FROM json_each(?) ORDER BY value ->> 1, value ->> 0`,
      JSON.stringify(rows.slice(at, at + STAGE_ROWS)))
    }
    return next
  }

  // copies the next `rows` staged entries of the job's first facet into the new entries table in rank order, with their
  // counts; returns whether the facet is done and the rows copied, and advances job.at to the last (ns, build)
  private sortSlice(job: EntriesRebuild, rows: number): { done: boolean; rows: number } {
    const { rs } = job
    const facet = job.facets[0]
    const past = job.at ? ' AND (ns > ? OR (ns = ? AND build > ?))' : ''
    const pastBinds = job.at ? [job.at[0], job.at[0], job.at[1]] : []
    const end = this.board.sql.first<{ ns: number; build: number }>(`SELECT ns, build FROM e${rs}_stage WHERE facet = ?${past}
      ORDER BY ns, build LIMIT 1 OFFSET ?`, facet, ...pastBinds, rows - 1)
    const upto = end ? ' AND (ns < ? OR (ns = ? AND build <= ?))' : ''
    const binds = [facet, ...pastBinds, ...(end ? [end.ns, end.ns, end.build] : [])]
    this.board.sql.run(`INSERT INTO e${rs}_new (facet, ns, build, sr, cell, er)
      SELECT facet, ns, build, sr, cell, er FROM e${rs}_stage WHERE facet = ?${past}${upto} ORDER BY ns, build`, ...binds)
    const copied = end ? rows : this.board.sql.first<{ n: number }>(`SELECT changes() AS n`)!.n
    this.board.sql.run(`INSERT INTO c${rs}_new (facet, sr, bucket, n)
      SELECT ${facet}, sr, ${bucketSql('ns')} AS b, COUNT(*) FROM e${rs}_stage WHERE facet = ?${past}${upto} GROUP BY sr, b
      ON CONFLICT (facet, sr, bucket) DO UPDATE SET n = n + excluded.n`, ...binds)
    this.board.sql.run(`INSERT INTO k${rs}_new (facet, sr, er, n)
      SELECT ${facet}, sr, er, COUNT(*) FROM e${rs}_stage WHERE facet = ?${past}${upto} GROUP BY sr, er
      ON CONFLICT (facet, sr, er) DO UPDATE SET n = n + excluded.n`, ...binds)
    if (!end) return { done: true, rows: copied }
    job.at = [end.ns, end.build]
    return { done: false, rows: copied }
  }

  // rename the rebuilt tables to the original names and reload the counts in memory
  private swapEntries(rs: number): void {
    this.board.sql.run(`DROP TABLE e${rs}_stage`)
    this.board.sql.run(`DROP TABLE e${rs}`)
    this.board.sql.run(`ALTER TABLE e${rs}_new RENAME TO e${rs}`)
    this.board.sql.run(`DROP TABLE c${rs}`)
    this.board.sql.run(`ALTER TABLE c${rs}_new RENAME TO c${rs}`)
    this.board.sql.run(`DROP TABLE k${rs}`)
    this.board.sql.run(`ALTER TABLE k${rs}_new RENAME TO k${rs}`)
    this.board.entries.setErPending(this.board.entries.erPending().filter((other) => other !== rs))
    this.board.rank(rs).reset()
  }

  // applies an entry listed (1) or unlisted (-1) during a rebuild to what the rebuild has written: the staging table
  // for a staged build and an unsorted facet, the new tables for a sorted facet
  mirrorEntry(rs: number, local: number, entry: FacetEntry, sr: number, er: number, delta: 1 | -1): void {
    const job = this.rebuildJob()
    if (!job || job.rs !== rs) return
    const ns = nsOf(entry.q)
    // already copied: a sorted facet, or the current one up to its cursor
    const at = job.facets[0] === entry.facet ? job.at : null
    const sorted = job.phase === 'sort' && (!job.facets.includes(entry.facet) || (at != null && (ns < at[0] || (ns === at[0] && local <= at[1]))))
    if (!sorted) {
      // skip a build not staged yet, whose scores the stage reads later
      if (job.phase === 'stage' && (job.from == null || local >= job.from)) return
      if (delta < 0) this.board.sql.run(`DELETE FROM e${rs}_stage WHERE facet = ? AND build = ?`, entry.facet, local)
      else this.board.sql.run(`INSERT OR REPLACE INTO e${rs}_stage (facet, build, ns, sr, cell, er) VALUES (?, ?, ?, ?, ?, ?)`, entry.facet, local,
        nsOf(entry.q), sr, entry.cell, er)
      return
    }
    // the band written by the rebuild for the removed row; the old table's band can be unwritten
    let band = er
    if (delta < 0) {
      band = this.board.sql.first<{ er: number }>(`SELECT er FROM e${rs}_new WHERE facet = ? AND ns = ? AND build = ?`, entry.facet, ns, local)?.er ?? er
      this.board.sql.run(`DELETE FROM e${rs}_new WHERE facet = ? AND ns = ? AND build = ?`, entry.facet, ns, local)
    } else {
      this.board.sql.run(`INSERT INTO e${rs}_new (facet, ns, build, sr, cell, er) VALUES (?, ?, ?, ?, ?, ?)`, entry.facet, ns, local, sr, entry.cell, er)
    }
    this.board.sql.run(`INSERT INTO c${rs}_new (facet, sr, bucket, n) VALUES (?, ?, ?, ?)
      ON CONFLICT (facet, sr, bucket) DO UPDATE SET n = n + excluded.n`, entry.facet, sr, bucketOf(entry.q), delta)
    this.board.sql.run(`INSERT INTO k${rs}_new (facet, sr, er, n) VALUES (?, ?, ?, ?)
      ON CONFLICT (facet, sr, er) DO UPDATE SET n = n + excluded.n`, entry.facet, sr, band, delta)
  }

  // a ruleset's counts from its entries, with q = -ns bucketed as in score.ts bucketOf
  countEntries(rs: number): void {
    this.board.sql.run(`DELETE FROM c${rs}`)
    this.board.sql.run(`INSERT INTO c${rs} (facet, sr, bucket, n) SELECT facet, sr, ${bucketSql('ns')} AS b, COUNT(*) FROM e${rs} GROUP BY facet, sr, b`)
    this.board.sql.run(`DELETE FROM k${rs}`)
    this.board.sql.run(`INSERT INTO k${rs} (facet, sr, er, n) SELECT facet, sr, er, COUNT(*) FROM e${rs} WHERE er IS NOT NULL GROUP BY facet, sr, er`)
    this.board.rank(rs).reset()
  }

  // delete the rows whose `column` is in [lo, hi] in place, or (swap) copy the remaining rows to a new table that takes
  // the old one's name and indexes
  cut(table: string, column: string, lo: number, hi: number, swap: boolean): void {
    if (!swap) {
      this.board.sql.run(`DELETE FROM ${table} WHERE ${column} BETWEEN ? AND ?`, lo, hi)
      return
    }
    const ddl = this.board.sql.all<{ type: string; sql: string }>(`SELECT type, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL`, table)
    const create = ddl.find((row) => row.type === 'table')
    if (!create) throw new Error(`board: no table ${table}`)
    const kept = `${table}_kept`
    this.board.sql.run(`DROP TABLE IF EXISTS ${kept}`)
    this.board.sql.run(create.sql.replace(/^CREATE TABLE (IF NOT EXISTS )?"?\w+"?/i, `CREATE TABLE ${kept}`))
    this.board.sql.run(`INSERT INTO ${kept} SELECT * FROM ${table} WHERE ${column} NOT BETWEEN ? AND ?`, lo, hi)
    this.board.sql.run(`DROP TABLE ${table}`)
    this.board.sql.run(`ALTER TABLE ${kept} RENAME TO ${table}`)
    for (const index of ddl.filter((row) => row.type === 'index')) this.board.sql.run(index.sql)
  }
}

// entry rows staged per statement; about 35 json characters each, so a chunk stays well under 1 MB
const STAGE_ROWS = 20_000

// a rebuild in progress (rebuildEntries): the current ruleset, its phase, the next build local to stage (null once
// every range is staged), the facets left to sort, the last copied (ns, build) of the first facet (null before its
// first slice), and the remaining rulesets
interface EntriesRebuild { rs: number; phase: 'stage' | 'sort'; from: number | null; facets: number[]; at?: [number, number] | null
  rest: number[] }

// an entry's count bucket in sql, from its ns (-q), as in score.ts bucketOf
const bucketSql = (ns: string) =>
  `MAX(0, MIN(${BUCKETS - 1}, CASE WHEN ${Q_OFFSET} - ${ns} >= 0 THEN (${Q_OFFSET} - ${ns}) / ${1 << BUCKET_SHIFT} ELSE 0 END))`
