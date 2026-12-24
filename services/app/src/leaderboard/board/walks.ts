/*
  Author: Runor Ewhro
  description: the paced walks over a board's builds: a rollout's fan-out (copying seeded builds with their scores), a
               rescore of every build, and the fill of missing jobs, each admitting builds as open jobs finish.
*/

import { SEED_LOCAL_FLOOR } from '../../platform/shared/ids.ts'
import { emptyScores, type PackedScore, writeScore } from './scorePack.ts'
import type { JobOrder } from '../shared/board.ts'
import type { BoardStore } from './store.ts'
import { snapshotWeapon, CELL_STATUS, JOB, LANE_CODE, OPEN_BULK_JOBS, rankedCell, slotsOf, WALKS, STATE } from './model.ts'

export class Walker {
  constructor(private readonly board: BoardStore) {}

  // the next builds of a ruleset's rollout walk (by build id), as bulk-lane job orders; done after the last build.
  // readers do not see it unless it opened a job on the live ruleset (a build that had none)
  fanOutSlice(rs: number, limit: number, now: number, openJobs = OPEN_BULK_JOBS): { orders: JobOrder[]; done: boolean } {
    return this.board.write(() => {
      if (!this.board.rulesets.has(rs)) return { orders: [], done: true }
      // admit builds only while the ruleset has fewer than `openJobs` open jobs; copied seeds open no jobs and have a
      // separate budget
      const room = Math.min(limit, openJobs - this.board.jobs.openBulkJobs(rs))
      if (room <= 0) return { orders: [], done: false }
      const cursor = this.board.sql.first<{ cursor: number }>(`SELECT cursor FROM rulesets WHERE rs = ?`, rs)!.cursor
      const ids = this.board.sql.all<{ id: number }>(`SELECT id FROM builds WHERE id > ? AND state = ${STATE.active} ORDER BY id LIMIT ?`, cursor, room + SEED_CARRY_SLICE)
      const orders: JobOrder[] = []
      let scored = 0, carried = 0, last: number | null = null
      for (const { id } of ids) {
        const seed = id >= SEED_LOCAL_FLOOR
        if (seed && carried >= SEED_CARRY_SLICE) break // start of the next slice
        if (seed && this.carrySeed(rs, id, now)) { carried += 1; last = id; continue }
        if (scored >= room) break
        scored += 1
        last = id
        for (const order of this.board.jobs.ensureJobs(id, 'bulk', now)) {
          const info = this.board.rulesets.get(order.rs)!
          orders.push(order.rs === rs ? this.board.jobs.offered(info, this.board.job(rs, id)!) : order)
        }
      }
      if (last != null) this.board.sql.run(`UPDATE rulesets SET cursor = ? WHERE rs = ?`, last, rs)
      return { orders, done: last == null ? ids.length === 0 : last === ids[ids.length - 1]!.id && ids.length < room + SEED_CARRY_SLICE }
    }, { stage: ({ orders }) => rs !== this.board.live && orders.every((order) => order.rs !== this.board.live) })
  }

  // copies a seeded build (leaderboard/features/devdata/seed.ts) into a rollout: its modelled scores, cell by cell from the source
  // or live ruleset on the scenarios both score, finished immediately without its own detail object. returns false
  // when there is no finished job to copy, and the build is scored
  private carrySeed(rs: number, local: number, now: number): boolean {
    const info = this.board.rulesets.get(rs)!
    if (this.board.job(rs, local)) return true
    const from = this.board.rulesets.get(info.reuseFrom ?? this.board.live ?? -1)
    if (!from || from.rs === rs) return false
    const old = this.board.job(from.rs, local)
    if (!old || (old.status !== JOB.scored && old.status !== JOB.failed)) return false
    const byKey = new Map([...info.cells.values()].map((cell) => [cell.key, cell]))
    let cells = emptyScores(slotsOf(info))
    let count = 0
    const moved: Array<{ cell: number; status: number; q: number | null; damage: number | null }> = []
    for (const row of this.board.scores(from.rs, local)) {
      const cell = byKey.get(from.cells.get(row.cell)?.key ?? '')
      if (!cell || row.status === CELL_STATUS.error) continue
      const score: PackedScore = { ...row, cell: cell.cell }
      cells = writeScore(cells, score)
      this.board.scoring.noteDefects(rs, local, null, score)
      count += 1
      moved.push({ cell: cell.cell, status: row.status, q: row.q, damage: row.damage })
    }
    const best = rankedCell(info, moved, snapshotWeapon(this.board.build(local)?.snap ?? null))
    if (count) this.board.sql.run(`INSERT INTO s${rs} (build, cells) VALUES (?, ?)`, local, cells)
    this.board.sql.run(`INSERT INTO w${rs} (build, weapon, stats) SELECT build, weapon, stats FROM w${from.rs} WHERE build = ?`, local)
    // detail_at 0: finished without its own object (seeds read the board's template), listed with the rollout's entries
    this.board.sql.run(`INSERT INTO j${rs} (build, gen, expected, done, status, best_cell, best_q, lane, created_at, progress_at, sent_at,
        finished_at, detail_at, listed_sr) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
    local, this.board.jobs.nextGen(), info.cells.size, count, best ? JOB.scored : JOB.failed, best?.cell ?? null, best?.q ?? null, LANE_CODE.bulk,
    now, now, now, now)
    return true
  }

  // whether a rollout or rescore walk has builds left and room to admit them under `openJobs`
  hasRolloutWork(openJobs = OPEN_BULK_JOBS): boolean {
    for (const info of this.board.activeRulesets()) {
      if (info.rs === this.board.live || this.board.jobs.openBulkJobs(info.rs) >= openJobs) continue
      const cursor = this.board.sql.first<{ cursor: number }>(`SELECT cursor FROM rulesets WHERE rs = ?`, info.rs)!.cursor
      if (this.board.sql.first(`SELECT 1 FROM builds WHERE id > ? AND state = ${STATE.active} LIMIT 1`, cursor)) return true
    }
    for (const kind of WALKS) {
      for (const rs of Object.keys(this.walks(kind)).map(Number)) if (this.board.jobs.openBulkJobs(rs) < openJobs) return true
    }
    return false
  }

  // rulesets with a walk in progress, mapped to the last build id reached (meta 'rescore_walk' / 'fill_walk'). a
  // rescore walk restarts every stored build's job; a fill walk creates missing jobs (a seed batch's unscored builds)
  walks(kind: Walk): Record<number, number> {
    const walks = JSON.parse(this.board.meta<string>(`${kind}_walk`) ?? '{}') as Record<number, number>
    for (const rs of Object.keys(walks).map(Number)) if (!this.board.rulesets.has(rs)) delete walks[rs]
    return walks
  }

  // rulesets a rescore of every build is walking
  rescoreWalks(): Record<number, number> {
    return this.walks('rescore')
  }

  // starts a rescore of every stored build on a ruleset, from the first build: the alarm restarts builds by id while
  // the ruleset has fewer than OPEN_BULK_JOBS open jobs (walkSlice). returns the number of builds
  startRescoreWalk(rs: number): number {
    return this.board.write(() => {
      if (!this.board.rulesets.has(rs)) return 0
      this.board.setMeta('rescore_walk', JSON.stringify({ ...this.walks('rescore'), [rs]: 0 }))
      return this.board.jobs.keptBuilds()
    })
  }

  // starts a fill walk on every ruleset from just before `from`, or from the position of a walk in progress when
  // earlier
  startFillWalk(from: number): void {
    const walks = this.walks('fill')
    for (const rs of this.board.rulesets.keys()) walks[rs] = Math.min(walks[rs] ?? Infinity, from - 1)
    this.board.setMeta('fill_walk', JSON.stringify(walks))
  }

  // the next builds of a rescore walk, restarted on the bulk lane and returned as orders; the walk ends past the last
  // build
  rescoreSlice(rs: number, limit: number, now: number): JobOrder[] {
    return this.walkSlice('rescore', rs, limit, now)
  }

  // the next walk builds as bulk orders, up to the ruleset's free room under `openJobs`; a rescore walk restarts each
  // job, and a fill walk creates missing ones. readers see only a walk of the live ruleset
  walkSlice(kind: Walk, rs: number, limit: number, now: number, openJobs = OPEN_BULK_JOBS): JobOrder[] {
    return this.board.write(() => {
      const walks = this.walks(kind)
      if (walks[rs] == null) return []
      const room = Math.min(limit, openJobs - this.board.jobs.openBulkJobs(rs))
      if (room <= 0) return []
      const info = this.board.rulesets.get(rs)!
      const ids = this.board.sql.all<{ id: number }>(`SELECT id FROM builds WHERE id > ? AND state = ${STATE.active} ORDER BY id LIMIT ?`, walks[rs], room)
      const orders: JobOrder[] = []
      for (const { id } of ids) {
        if (kind === 'rescore') {
          const order = this.board.jobs.restartJob(rs, id, 'bulk', now)
          if (order) orders.push(order)
        } else if (!this.board.job(rs, id)) {
          this.board.sql.run(`INSERT INTO j${rs} (build, gen, expected, done, status, lane, created_at, progress_at) VALUES (?, ?, ?, 0, 0, ?, ?, ?)`,
            id, this.board.jobs.nextGen(), info.cells.size, LANE_CODE.bulk, now, now)
          orders.push(this.board.jobs.orderOf(info, this.board.job(rs, id)!))
        }
      }
      if (ids.length < room) delete walks[rs]
      else walks[rs] = ids[ids.length - 1].id
      this.board.setMeta(`${kind}_walk`, JSON.stringify(walks))
      return orders
    }, { stage: rs !== this.board.live })
  }

  // whether a ruleset's walk has finished, all its jobs are done and its entries are written
  rulesetSettled(rs: number): boolean {
    if (!this.board.rulesets.has(rs)) return true
    return this.walked(rs) && !this.board.rebuild.entriesPending(rs)
  }

  // whether a ruleset's walk has finished and all its jobs are done
  walked(rs: number): boolean {
    if (!this.board.rulesets.has(rs)) return true
    const cursor = this.board.sql.first<{ cursor: number }>(`SELECT cursor FROM rulesets WHERE rs = ?`, rs)!.cursor
    const behind = this.board.sql.first(`SELECT 1 FROM builds WHERE id > ? AND state = ${STATE.active} LIMIT 1`, cursor)
    return !behind && !this.board.sql.first(`SELECT 1 FROM j${rs} WHERE status = 0 LIMIT 1`)
  }
}

export type Walk = typeof WALKS[number]

// seeded builds copied per rollout walk slice (fanOutSlice), which open no jobs
const SEED_CARRY_SLICE = 2_000
