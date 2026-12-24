/*
  Author: Runor Ewhro
  description: test data: writes a seed batch's builds into the board, with modelled scores in written mode, and
               purges whole batches.
*/

import { toQ } from '../shared/score.ts'
import { SEED_CLONE_FLOOR, SEED_LOCAL_FLOOR } from '../../platform/shared/ids.ts'
import { srOf } from './rank.ts'
import { emptyScores, writeScore } from './scorePack.ts'
import { pickRanked, rankedWeapons } from './weaponMatch.ts'
import type { SeedInput, SeedPlaced, SeedPurged } from '../shared/board.ts'

import type { BoardStore } from './store.ts'
import {
  better, snapshotWeapon, CELL_STATUS, flagsOf, JOB, PLAYER_FLAG, type PlayerRow, regionKey, RULESET, shownBuild,
  slotsOf, STATE,
} from './model.ts'

// a batch's range: wholly seeded locals, or wholly cloned ones
const seedRange = (lo: number, hi: number) => hi >= lo && (lo >= SEED_LOCAL_FLOOR || (lo >= SEED_CLONE_FLOOR && hi < SEED_LOCAL_FLOOR))

export class Seeds {
  constructor(private readonly board: BoardStore) {}

  // inserts a seed batch's builds (leaderboard/features/devdata/seed.ts) at locals in the batch's range, one statement per table
  // from json; existing builds are unchanged. written builds (with scores) finish immediately on the live ruleset,
  // and the rest wait for the scorer. the entries are marked stale and written in key order when the batch finishes
  // (rebuildEntries), because writing them per chunk scatters them across the index
  seed(input: SeedInput): SeedPlaced {
    return this.board.write(() => {
      const [lo, hi] = input.range
      if (!seedRange(lo, hi) || input.builds.some((build) => build.local < lo || build.local > hi)) {
        throw new Error('board: a seeded build takes a local in its batch\'s range')
      }
      if ([...this.board.rulesets.values()].some((info) => info.state === RULESET.rolling)) throw new Error('board: no seeding while a rollout runs')
      const placed: SeedPlaced = { inserted: 0, players: [], uploads: [], orders: [] }
      if (!input.builds.length) return placed
      const locals = input.builds.map((build) => build.local)
      const here = new Set(this.board.sql.all<{ id: number }>(`SELECT id FROM builds WHERE id BETWEEN ? AND ?`, Math.min(...locals), Math.max(...locals))
        .map((row) => row.id))
      const fresh = input.builds.filter((build) => !here.has(build.local))
      this.board.sql.run(`INSERT INTO players (uid, name, region, flags, ver)
        SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?) WHERE true ON CONFLICT (uid) DO NOTHING`,
      JSON.stringify(input.players.map((facts) => [facts.uid, facts.name, facts.region, flagsOf(facts), facts.ver])))
      if (!fresh.length) return placed
      placed.inserted = fresh.length
      const written = fresh.every((build) => build.scores)
      if (!written && fresh.some((build) => build.scores)) throw new Error('board: a chunk is written or scored, not both')
      const live = this.board.live == null ? null : this.board.rulesets.get(this.board.live)!
      if (written && !live) throw new Error('board: written seeds need a live ruleset')
      const byUid = new Map<number, typeof fresh>()
      for (const build of fresh) byUid.set(build.uid, [...byUid.get(build.uid) ?? [], build])
      const players = new Map(this.board.sql.all<PlayerRow>(`SELECT * FROM players WHERE uid IN (SELECT value FROM json_each(?))`,
        JSON.stringify([...byUid.keys()])).map((row) => [row.uid, row]))
      const hex = (bytes: Uint8Array | null) => (bytes ? Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('') : null)
      const buildRows: unknown[][] = []
      if (!written) {
        for (const [uid, group] of byUid) {
          for (const build of group) {
            buildRows.push([build.local, uid, build.seq, STATE.active, build.card, build.snapHash, hex(build.snap), build.drawnAt, build.at,
              build.at, null])
          }
        }
        this.insertBuilds(buildRows)
        // queue their jobs through a paced walk over the batch (walkSlice 'fill'), because a batch can contain millions of
        // builds
        this.board.walker.startFillWalk(Math.min(...fresh.map((build) => build.local)))
      } else {
        const info = live!
        const byKey = new Map([...info.cells.values()].map((cell) => [cell.key, cell]))
        const scoreRows: unknown[][] = [], statRows: unknown[][] = [], jobRows: unknown[][] = []
        let gen = this.board.meta<number>('next_gen') ?? 1
        for (const [uid, group] of byUid) {
          const scored = group.map((build) => {
            const rows = build.scores!.flatMap((row) => {
              const cell = byKey.get(row.key)
              return cell ? [{ cell: cell.cell, status: CELL_STATUS.ok, q: toQ(row.score), damage: row.damage, dpr: row.dpr, key: cell.key }] : []
            })
            const best = pickRanked(rows, (cell) => info.cells.get(cell)!.weaponId, rankedWeapons(info.weapons, info.weaponMatch,
              snapshotWeapon(build.snap)), better)
            return { build, rows, best }
          })
          const player = players.get(uid) ?? null
          for (const { build, rows, best } of scored) {
            buildRows.push([build.local, uid, build.seq, STATE.active, build.card, build.snapHash, hex(build.snap), build.drawnAt, build.at,
              build.at, build.at])
            let cells = emptyScores(slotsOf(info))
            for (const row of rows) cells = writeScore(cells, { cell: row.cell, status: CELL_STATUS.ok, q: row.q, damage: row.damage, dpr: row.dpr, flags: 0, reason: null })
            if (rows.length) scoreRows.push([build.local, hex(cells)])
            if (best && build.stats) statRows.push([build.local, info.cells.get(best.cell)!.weaponId, hex(build.stats)])
            const listed = best != null && !(player && player.flags & PLAYER_FLAG.unlisted)
            const sr = listed ? srOf(build.seq, regionKey(player)) : null
            // detail_at 0: finished without its own object (seeds read the board's template)
            jobRows.push([build.local, gen++, info.cells.size, rows.length, best ? JOB.scored : JOB.failed, best?.cell ?? null, best?.q ?? null,
              build.at, sr])
          }
        }
        this.board.setMeta('next_gen', gen)
        const rs = info.rs
        this.insertBuilds(buildRows)
        this.board.sql.run(`INSERT INTO s${rs} (build, cells) SELECT value ->> 0, unhex(value ->> 1) FROM json_each(?)`, JSON.stringify(scoreRows))
        this.board.sql.run(`INSERT INTO w${rs} (build, weapon, stats) SELECT value ->> 0, value ->> 1, unhex(value ->> 2) FROM json_each(?)`,
          JSON.stringify(statRows))
        this.board.sql.run(`INSERT INTO j${rs} (build, gen, expected, done, status, best_cell, best_q, lane, created_at, progress_at, sent_at,
            finished_at, detail_at, listed_sr)
          SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6, 1, value ->> 7, value ->> 7,
            value ->> 7, value ->> 7, 0, value ->> 8 FROM json_each(?)`, JSON.stringify(jobRows))
        // the rebuild writes the listed builds' entries, which are stale until then; a rebuild that started before these rows
        // restarts
        this.board.rebuild.abandonRebuild()
        this.board.rebuild.markStale('all', input.now)
      }
      // the fields D1 shows for each player and upload on this board
      for (const uid of byUid.keys()) {
        placed.players.push(this.board.standings.standingOf(uid))
        const shown = shownBuild({ state: STATE.active, verified: 1, owner_hidden_at: null }, players.get(uid)?.flags ?? 0)
        for (const build of byUid.get(uid)!) {
          placed.uploads.push({ gbid: this.board.gbid(build.local), uid, at: build.at, shown })
        }
      }
      return placed
    })
  }

  private insertBuilds(rows: unknown[][]): void {
    this.board.sql.run(`INSERT INTO builds (id, uid, seq, state, card, snap_h, snap, drawn_at, created_at, last_seen_at, scored_at)
      SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, unhex(value ->> 6), value ->> 7, value ->> 8,
        value ->> 9, value ->> 10 FROM json_each(?)`, JSON.stringify(rows))
  }

  // removes a seed batch: every build at a local in `range`, and the players in `uids` left without builds. tables
  // mostly filled by the batch are copied without it and swapped in, and others deleted in place; counts are
  // recomputed from the remaining entries
  purgeSeeds(range: [number, number], uids: [number, number]): SeedPurged {
    return this.board.write(() => {
      const [lo, hi] = range
      if (!seedRange(lo, hi)) throw new Error('board: a seed range lies above SEED_LOCAL_FLOOR or between SEED_CLONE_FLOOR and it')
      const doomed = this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds WHERE id BETWEEN ? AND ?`, lo, hi)!.n
      const purged: SeedPurged = { builds: doomed, players: 0, detail: [] }
      if (doomed) {
        const all = this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds`)!.n
        const swap = doomed * 2 > all
        for (const info of this.board.rulesets.values()) {
          for (const row of this.board.sql.all<{ build: number; from: number | null }>(`SELECT build, detail_from AS "from" FROM j${info.rs}
            WHERE build BETWEEN ? AND ? AND detail_at > 0`, lo, hi)) {
            purged.detail.push({ rulesetId: row.from == null ? info.id : this.board.rulesetIdOf(row.from), local: row.build })
          }
          for (const table of ['s', 'x', 'w', 'j', 'd']) this.board.rebuild.cut(`${table}${info.rs}`, 'build', lo, hi, swap)
          // remove the entries in the same way and recount the rest; a stale board's rebuild restarts on the remaining rows
          this.board.rebuild.cut(`e${info.rs}`, 'build', lo, hi, swap)
          this.board.rebuild.countEntries(info.rs)
        }
        this.board.rebuild.cut('events', 'build', lo, hi, swap)
        this.board.rebuild.cut('builds', 'id', lo, hi, swap)
        // restart a rebuild that began over the removed rows
        if (this.board.rebuild.entriesStale()) this.board.rebuild.abandonRebuild()
      }
      const before = this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM players WHERE uid BETWEEN ? AND ?`, uids[0], uids[1])!.n
      this.board.sql.run(`DELETE FROM players WHERE uid BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM builds b WHERE b.uid = players.uid)`,
        uids[0], uids[1])
      purged.players = before - this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM players WHERE uid BETWEEN ? AND ?`, uids[0], uids[1])!.n
      return purged
    })
  }
}
