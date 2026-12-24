/*
  Author: Runor Ewhro
  description: grouped bulk work: stages cells and cuts them into group messages of builds that share a scenario cell
               and a program key, sized by the cell's measured cost.
*/

import { snapshotProgramKey } from '@lb/contract/programKey'
import { unpackSnapshot } from '../shared/snapshotPack.ts'
import type { GroupOrder, JobOrder, Lane, RescoreRequest } from '../shared/board.ts'
import type { BoardStore } from './store.ts'
import { GROUP_BUDGET_MS, GROUP_MAX, GROUP_WAIT_MS, hash53, JOB } from './model.ts'

export class Groups {
  constructor(private readonly board: BoardStore) {}

  private costs: { at: number; byKey: Map<string, number> } | null = null

  private groupCostCache: { at: number; byKey: Map<string, number> } | null = null

  // each scenario's mean scoring time on this board over the last two weeks, by key, shared across rulesets
  cellCosts(now = Date.now()): Map<string, number> {
    if (this.costs && now - this.costs.at < COSTS_MS) return this.costs.byKey
    this.costs = { at: now, byKey: this.meanCosts(now, null) }
    return this.costs.byKey
  }

  // each scenario's mean bulk-lane cost per build, by key; every build of a group records its share of the group's time
  private groupCosts(now = Date.now()): Map<string, number> {
    if (this.groupCostCache && now - this.groupCostCache.at < COSTS_MS) return this.groupCostCache.byKey
    this.groupCostCache = { at: now, byKey: this.meanCosts(now, 'bulk') }
    return this.groupCostCache.byKey
  }

  // mean ms by scenario key over the latest COSTS_SAMPLE timings in the window (of one lane, or all)
  meanCosts(now: number, lane: Lane | null): Map<string, number> {
    const rows = this.board.sql.all<{ key: string; ms: number }>(`SELECT c.key, AVG(t.ms) AS ms FROM (SELECT rs, cell, ms, lane FROM timings
      WHERE at >= ? ORDER BY at DESC LIMIT ?) t JOIN cells c ON c.rs = t.rs AND c.cell = t.cell
      ${lane ? 'WHERE t.lane = ?' : ''} GROUP BY c.key`, now - COSTS_WINDOW_MS, COSTS_SAMPLE, ...(lane ? [lane] : []))
    return new Map(rows.map((row) => [row.key, row.ms]))
  }

  // builds per group for a cell: as many as fit GROUP_BUDGET_MS at the cell's per-build cost, up to GROUP_MAX
  groupSize(key: string, now = Date.now()): number {
    const ms = this.groupCosts(now).get(key) ?? GROUP_BUILD_MS
    return Math.max(1, Math.min(GROUP_MAX, Math.floor(GROUP_BUDGET_MS / Math.max(1, ms))))
  }

  // a build's program key hash (domain/leaderboard/programKey.ts); builds with equal hashes are sent together
  private programKeyOf(local: number, cache: Map<number, number>): number {
    let key = cache.get(local)
    if (key === undefined) {
      const build = this.board.build(local)
      key = build ? hash53(snapshotProgramKey(unpackSnapshot(build.snap), true)) : 0
      cache.set(local, key)
    }
    return key
  }

  // stages bulk orders without a reuse offer for group messages (cutGroups) and marks their jobs sent, because staged
  // rows are durable. the live ruleset's first cell of each also measures the build's own stats
  stage(orders: JobOrder[], now: number): void {
    if (!orders.length) return
    this.board.write(() => {
      const keys = new Map<number, number>()
      for (const order of orders) {
        if (!this.board.rulesets.has(order.rs)) continue
        const pkey = this.programKeyOf(order.local, keys)
        order.cells.forEach((cell, index) => this.board.sql.run(`INSERT INTO n${order.rs} (cell, pkey, build, at, cs) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (cell, pkey, build) DO NOTHING`, cell.cell, pkey, order.local, now, index === 0 && order.rs === (this.board.liveRs ?? order.rs) ? 1 : 0))
        this.board.sql.run(`UPDATE j${order.rs} SET sent_at = ? WHERE build = ? AND gen = ? AND status = 0`, now, order.local, order.gen)
      }
    }, { stage: true })
  }

  // stages the cells that a reuse message returned for scoring
  stageRescore(rescore: RescoreRequest[], now: number): void {
    const keys = new Map<number, number>()
    for (const request of rescore) {
      const info = this.board.rulesets.get(request.rs)
      const job = info && this.board.job(request.rs, request.local)
      if (!info || !job || job.status !== JOB.scoring || job.gen !== request.gen) continue
      const pkey = this.programKeyOf(request.local, keys)
      for (const cell of request.cells) {
        if (!info.cells.has(cell)) continue
        this.board.sql.run(`INSERT INTO n${request.rs} (cell, pkey, build, at, cs) VALUES (?, ?, ?, ?, 0) ON CONFLICT (cell, pkey, build) DO NOTHING`,
          cell, pkey, request.local, now)
      }
    }
  }

  // whether bulk cells are staged, and when the oldest was
  stagedSince(): number | null {
    let oldest: number | null = null
    for (const rs of this.board.rulesets.keys()) {
      const row = this.board.sql.first<{ at: number | null }>(`SELECT MIN(at) AS at FROM n${rs}`)
      if (row?.at != null && (oldest == null || row.at < oldest)) oldest = row.at
    }
    return oldest
  }

  // cuts staged cells into group messages per ruleset, cell and program key, up to groupSize builds: full groups, and
  // groups whose oldest cell has waited `wait` ms (all with `flush`). builds whose job finished or restarted are
  // dropped. rows are deleted as they are cut, and the stalled-job sweep resumes a lost group
  cutGroups(now: number, wait = GROUP_WAIT_MS, flush = false): GroupOrder[] {
    return this.board.write(() => {
      const out: GroupOrder[] = []
      for (const info of this.board.rulesets.values()) {
        const size = new Map([...info.cells.values()].map((cell) => [cell.cell, this.groupSize(cell.key, now)]))
        const ready = this.board.sql.all<{ cell: number; pkey: number; n: number; first: number }>(`SELECT cell, pkey, COUNT(*) AS n, MIN(at) AS first
          FROM n${info.rs} GROUP BY cell, pkey`).filter((group) => flush || group.n >= (size.get(group.cell) ?? 1) || group.first <= now - wait)
          .sort((a, b) => b.n - a.n)
        for (const group of ready) {
          const most = size.get(group.cell) ?? 1
          let left = group.n
          while (left > 0 && out.length < GROUPS_PER_CUT) {
            const rows = this.board.sql.all<{ build: number; cs: number }>(`SELECT build, cs FROM n${info.rs} WHERE cell = ? AND pkey = ?
              ORDER BY build LIMIT ?`, group.cell, group.pkey, most)
            if (!rows.length) break
            // a partial remainder waits for more builds until it is old enough or `flush` is set
            if (rows.length < most && !flush && group.first > now - wait) break
            const builds: GroupOrder['builds'] = []
            for (const row of rows) {
              this.board.sql.run(`DELETE FROM n${info.rs} WHERE cell = ? AND pkey = ? AND build = ?`, group.cell, group.pkey, row.build)
              const job = this.board.job(info.rs, row.build)
              if (job && job.status === JOB.scoring) builds.push({ local: row.build, gen: job.gen, cs: row.cs === 1 })
            }
            left -= rows.length
            const cell = info.cells.get(group.cell)
            if (cell && builds.length) out.push({ rs: info.rs, rulesetId: info.id, cell: group.cell, key: cell.key, builds })
          }
          if (out.length >= GROUPS_PER_CUT) return out
        }
      }
      return out
    }, { stage: true })
  }

  // delete timings older than the window cellCosts and /admin/timings read, a slice at a time
  pruneTimings(now: number, limit = 10_000): number {
    return this.board.write(() => {
      // delete by rowid, which caps each statement at the limit even for runs of equal times
      const before = now - TIMINGS_KEEP_MS
      const rows = this.board.sql.all<{ id: number }>(`SELECT rowid AS id FROM timings WHERE at < ? ORDER BY at LIMIT ?`, before, limit)
      if (!rows.length) return 0
      this.board.sql.run(`DELETE FROM timings WHERE rowid IN (SELECT value FROM json_each(?))`, JSON.stringify(rows.map((row) => row.id)))
      return rows.length
    })
  }

  // whether there are timings older than TIMINGS_KEEP_MS to delete (pruneTimings)
  timingsToPrune(now: number): boolean {
    return this.board.sql.first(`SELECT 1 FROM timings WHERE at < ? LIMIT 1`, now - TIMINGS_KEEP_MS) != null
  }
}

// how long the scenario costs used to sort a bulk order are cached in memory
const COSTS_MS = 10 * 60_000

// window of the timings behind the costs (the timings table stores 14 days)
const COSTS_WINDOW_MS = 14 * 24 * 3600_000

// most recent timings averaged for costs; a full rollout writes millions in the window, and a sample of this size is
// accurate enough
const COSTS_SAMPLE = 50_000

// a build's cost in a group before the cell has bulk timings, about the p95 of a cell scored alone
const GROUP_BUILD_MS = 1_500

// groups cut in one call, which bounds one alarm's send
const GROUPS_PER_CUT = 100

// age at which scoring timings are deleted (cellCosts and /admin/timings read the last 14 days)
const TIMINGS_KEEP_MS = 14 * 24 * 3600_000
