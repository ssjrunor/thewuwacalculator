/*
  Author: Runor Ewhro
  description: the entries that rank listed builds: facet entries and Energy Regen band counts per scored ruleset, and
               the walk that picks ranked cells again after a change of the ranking rule or weapon match.
*/

import { nsOf, srOf } from './rank.ts'
import type { BoardStore } from './store.ts'
import {
  type BuildRow, cardWeapon, entriesOf, erBand, type FacetEntry, JOB, type JobRow, rankedCell, regionKey,
  shownBuild,
} from './model.ts'

export class Entries {
  constructor(private readonly board: BoardStore) {}

  // a board ranked under another rule version (RANK_RULE) picks every scored build's ranked cell again (rankSlice)
  checkRankRule(): void {
    if (this.board.meta<number>('rank_rule') === RANK_RULE) return
    this.board.atomic(() => {
      const walks = this.rankWalks()
      for (const rs of this.board.rulesets.keys()) {
        if (this.board.sql.first(`SELECT 1 FROM j${rs} WHERE status = ${JOB.scored} LIMIT 1`)) walks[rs] = 0
      }
      this.board.setMeta('rank_walk', Object.keys(walks).length ? JSON.stringify(walks) : null)
      this.board.setMeta('rank_rule', RANK_RULE)
    })
  }

  // entries

  // a build's entries on a ruleset, from its scores: its best cell, its best per team and per weapon, every cell
  private facetEntries(rs: number, local: number, bestCell: number, bestQ: number): FacetEntry[] {
    return entriesOf(this.board.rulesets.get(rs)!, this.board.scores(rs, local), bestCell, bestQ)
  }

  // whether a build is listed on a ruleset
  private listable(build: BuildRow, job: JobRow | null): boolean {
    if (!job || job.status !== JOB.scored || job.best_cell == null || job.best_q == null) return false
    return shownBuild(build, this.board.player(build.uid)?.flags ?? 0)
  }

  unlist(rs: number, local: number): void {
    const job = this.board.job(rs, local)
    if (!job || job.listed_sr == null) return
    const index = this.board.rank(rs)
    for (const entry of this.facetEntries(rs, local, job.best_cell!, job.best_q!)) {
      const er = this.board.sql.first<{ er: number | null }>(`SELECT er FROM e${rs} WHERE facet = ? AND ns = ? AND build = ?`, entry.facet,
        nsOf(entry.q), local)?.er
      this.board.sql.run(`DELETE FROM e${rs} WHERE facet = ? AND ns = ? AND build = ?`, entry.facet, nsOf(entry.q), local)
      index.add(entry.facet, job.listed_sr, entry.q, -1)
      // a band not yet written has no count to change
      if (er != null) this.countEr(rs, entry.facet, job.listed_sr, er, -1)
      this.board.rebuild.mirrorEntry(rs, local, entry, job.listed_sr, er ?? -1, -1)
    }
    this.board.sql.run(`UPDATE j${rs} SET listed_sr = NULL WHERE build = ?`, local)
    if (rs === this.board.live) this.board.scope!.uploads.add(local)
  }

  // the Energy Regen band of the stats a build's row shows in each weapon: its scored stats in that weapon, else its
  // card's (the selection in reads.rowOf)
  private erBands(rs: number, local: number, cardStats: Uint8Array | null): (weapon: number) => number {
    const bands = new Map(this.board.sql.all<{ weapon: number; stats: Uint8Array }>(`SELECT weapon, stats FROM w${rs} WHERE build = ?`, local)
      .map((row) => [row.weapon, erBand(row.stats)]))
    const card = erBand(cardStats)
    return (weapon) => bands.get(weapon) ?? card
  }

  private countEr(rs: number, facet: number, sr: number, er: number, delta: 1 | -1): void {
    this.board.sql.run(`INSERT INTO k${rs} (facet, sr, er, n) VALUES (?, ?, ?, ?) ON CONFLICT (facet, sr, er) DO UPDATE SET n = n + excluded.n`,
      facet, sr, er, delta)
  }

  // whether a ruleset's entries have their Energy Regen bands; an upgraded board has them after its rebuild
  erReady(rs: number): boolean {
    return !this.erPending().includes(rs)
  }

  erPending(): number[] {
    const text = this.board.meta<string>('er_pending')
    return text ? JSON.parse(text) as number[] : []
  }

  setErPending(rulesets: number[]): void {
    this.board.setMeta('er_pending', rulesets.length ? JSON.stringify(rulesets) : null)
  }

  list(rs: number, local: number): void {
    if (this.board.rebuild.isDeferred(rs)) return
    const build = this.board.build(local)
    const job = this.board.job(rs, local)
    if (!build || !job || job.listed_sr != null || !this.listable(build, job)) return
    const sr = srOf(build.seq, regionKey(this.board.player(build.uid)))
    const index = this.board.rank(rs)
    const bandOf = this.erBands(rs, local, build.card_stats)
    const cells = this.board.rulesets.get(rs)!.cells
    for (const entry of this.facetEntries(rs, local, job.best_cell!, job.best_q!)) {
      const er = bandOf(cells.get(entry.cell)!.weaponId)
      this.board.sql.run(`INSERT INTO e${rs} (facet, ns, build, sr, cell, er) VALUES (?, ?, ?, ?, ?, ?)`, entry.facet, nsOf(entry.q), local, sr,
        entry.cell, er)
      index.add(entry.facet, sr, entry.q, 1)
      this.countEr(rs, entry.facet, sr, er, 1)
      this.board.rebuild.mirrorEntry(rs, local, entry, sr, er, 1)
    }
    this.board.sql.run(`UPDATE j${rs} SET listed_sr = ? WHERE build = ?`, sr, local)
    if (rs === this.board.live) this.board.scope!.uploads.add(local)
  }

  // updates a build's entries on every ruleset to match its current state
  relist(local: number): void {
    for (const rs of this.board.rulesets.keys()) {
      this.unlist(rs, local)
      this.list(rs, local)
    }
    const build = this.board.build(local)
    if (build) this.board.scope!.uids.add(build.uid)
    // set its upload's visibility from the same state
    this.board.scope!.uploads.add(local)
  }

  // rulesets whose scored builds are being ranked again, each with the last build processed
  rankWalks(): Record<number, number> {
    return JSON.parse(this.board.meta<string>('rank_walk') ?? '{}') as Record<number, number>
  }

  rankPending(): boolean {
    return Object.keys(this.rankWalks()).length > 0
  }

  // picks the ranked cell again for a slice of scored builds, after the rule or the weapon match changed: relists a
  // build whose cell differs and resends its player's standing. returns whether builds remain
  rankSlice(limit: number): boolean {
    const walks = this.rankWalks()
    const rs = Number(Object.keys(walks)[0])
    if (!Number.isFinite(rs)) return false
    return this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      const jobs = info ? this.board.sql.all<{ build: number; best_cell: number | null; best_q: number | null; uid: number; snap: Uint8Array }>(
        `SELECT j.build, j.best_cell, j.best_q, b.uid, b.snap FROM j${rs} j JOIN builds b ON b.id = j.build
        WHERE j.build > ? AND j.status = ${JOB.scored} ORDER BY j.build LIMIT ?`, walks[rs], limit) : []
      for (const job of jobs) {
        const best = rankedCell(info!, this.board.scores(rs, job.build), cardWeapon(job.snap))
        if (!best || (best.cell === job.best_cell && best.q === job.best_q)) continue
        this.unlist(rs, job.build)
        this.board.sql.run(`UPDATE j${rs} SET best_cell = ?, best_q = ? WHERE build = ?`, best.cell, best.q, job.build)
        this.list(rs, job.build)
        if (rs === this.board.live) this.board.scope!.uids.add(job.uid)
      }
      if (jobs.length === limit) walks[rs] = jobs[jobs.length - 1].build
      else delete walks[rs]
      this.board.setMeta('rank_walk', Object.keys(walks).length ? JSON.stringify(walks) : null)
      return Object.keys(walks).length > 0
    })
  }
}

// version of the ranked cell rule (rankedCell); a board with another version ranks its builds again
// 1: the card's weapon, else matching board weapons (weaponMatch.ts), else every weapon
const RANK_RULE = 1
