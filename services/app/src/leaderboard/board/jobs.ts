/*
  Author: Runor Ewhro
  description: the jobs scoring a board's builds, one per build, ruleset and generation: orders for the queue,
               restarts, resumes, failures, and the counts for the health and rollout reports.
*/

import { fromQ } from '../shared/score.ts'
import { scoredCells } from './scorePack.ts'
import { rankedWeapons } from './weaponMatch.ts'
import type { JobOrder, Lane, OldCell, ReuseOffer } from '../shared/board.ts'
import type { BoardStore } from './store.ts'
import { snapshotWeapon, CELL_STATUS, DEFECT, JOB, type JobRow, LANE_CODE, type RulesetInfo, STATE } from './model.ts'

export class Jobs {
  constructor(private readonly board: BoardStore) {}

  // a job generation unused on this board, so results for restarted or deleted jobs are ignored
  nextGen(): number {
    const next = this.board.meta<number>('next_gen') ?? 1
    this.board.setMeta('next_gen', next + 1)
    return next
  }

  // creates the build's missing jobs on the live and rolling rulesets, and returns every unsent job's orders
  ensureJobs(local: number, lane: Lane, now: number): JobOrder[] {
    const orders: JobOrder[] = []
    for (const info of this.board.rulesets.values()) {
      let job = this.board.job(info.rs, local)
      if (!job) {
        this.board.sql.run(`INSERT INTO j${info.rs} (build, gen, expected, done, status, lane, created_at, progress_at)
          VALUES (?, ?, ?, 0, 0, ?, ?, ?)`, local, this.nextGen(), info.cells.size, LANE_CODE[lane], now, now)
        job = this.board.job(info.rs, local)!
        this.scoringMoved(info.rs, local, job.lane)
      }
      if (job.status === JOB.scoring && job.sent_at == null) orders.push(this.orderOf(info, job))
    }
    return orders
  }

  orderOf(info: RulesetInfo, job: JobRow): JobOrder {
    const done = new Set(scoredCells(this.board.scoreBlob(info.rs, job.build)))
    let cells = [...info.cells.values()].filter((cell) => !done.has(cell.cell)).map((cell) => ({ cell: cell.cell, key: cell.key }))
    // order bulk work slowest scenario first, which starts the longest cells early, and new uploads in team order, which
    // scores the best team first
    if (job.lane === LANE_CODE.bulk && cells.length > 1) {
      const costs = this.board.groups.cellCosts()
      cells = cells.map((cell, index) => ({ cell, index, ms: costs.get(cell.key) ?? 0 }))
        .sort((a, b) => b.ms - a.ms || a.index - b.index).map((entry) => entry.cell)
    }
    return { rs: info.rs, rulesetId: info.id, local: job.build, gen: job.gen, lane: laneName(job.lane), cells }
  }

  // the reuse offer of a rolling ruleset's fan-out: the build's scores on the source ruleset for scenarios both score,
  // from a finished job, with error rows rescored. undefined when the rollout reuses nothing, the source ruleset has
  // ended, or the job has started
  private reuseOffer(info: RulesetInfo, job: JobRow): ReuseOffer | undefined {
    const from = info.reuseFrom == null || info.rs === this.board.live ? null : this.board.rulesets.get(info.reuseFrom)
    if (!from || job.done > 0 || job.resumes > 0) return undefined
    const old = this.board.job(from.rs, job.build)
    if (!old || old.status !== JOB.scored) return undefined
    // a cell its sample check found scoring differently is scored again without an offer
    const byKey = new Map([...info.cells.values()].map((cell) => [cell.key, cell.reuse ?? true]))
    const wanted = new Set([...byKey].filter(([, reuse]) => reuse !== false).map(([key]) => key))
    const stats = new Map(this.board.sql.all<{ weapon: number; stats: Uint8Array }>(`SELECT weapon, stats FROM w${from.rs} WHERE build = ?`, job.build)
      .map((row) => [row.weapon, row.stats]))
    const cells: OldCell[] = []
    for (const row of this.board.scores(from.rs, job.build)) {
      const cell = from.cells.get(row.cell)
      if (!cell || !wanted.has(cell.key) || row.status === CELL_STATUS.error) continue
      cells.push({ key: cell.key, status: row.status === CELL_STATUS.ok ? 'ok' : 'unsupported', score: row.q == null ? null : fromQ(row.q),
        damage: row.damage, dpr: row.dpr, flags: row.flags, reason: this.board.reasonText(row.reason), stats: stats.get(cell.weaponId) ?? null,
        ...(byKey.get(cell.key) === 'program' ? { program: true as const } : {}) })
    }
    // the offer names the ruleset whose detail object the old job reads, which can be an earlier one
    const detailId = old.detail_from != null ? this.board.rulesetIdOf(old.detail_from) : from.id
    return cells.length ? { from: from.rs, fromId: from.id, detailId, old: cells } : undefined
  }

  // an order with its job's reuse offer
  offered(info: RulesetInfo, job: JobRow): JobOrder {
    const order = this.orderOf(info, job)
    const reuse = this.reuseOffer(info, job)
    return reuse ? { ...order, reuse } : order
  }

  // marks the orders as sent to the queue
  markSent(orders: Array<Pick<JobOrder, 'rs' | 'local' | 'gen'>>, now: number): void {
    if (!orders.length) return
    this.board.write(() => {
      for (const order of orders) {
        if (!this.board.rulesets.has(order.rs)) continue
        this.board.sql.run(`UPDATE j${order.rs} SET sent_at = ? WHERE build = ? AND gen = ? AND status = 0`, now, order.local, order.gen)
      }
    }, { stage: true })
  }

  // restart a build's job on a ruleset (a rescore) and delete its scores and entries there
  restartJob(rs: number, local: number, lane: Lane, now: number): JobOrder | null {
    return this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      const build = this.board.build(local)
      if (!info || !build || build.state !== STATE.active) return null
      this.board.entries.unlist(rs, local)
      this.dropScores(rs, local)
      // recheck the purge of an ended ruleset whose object this job read, since the object may have no readers left
      const from = this.board.job(rs, local)?.detail_from
      if (from != null && !this.board.rulesets.has(from)) this.board.details.queueDetailPurge(this.board.rulesetIdOf(from))
      const gen = this.nextGen()
      this.board.sql.run(`INSERT INTO j${rs} (build, gen, expected, done, status, lane, created_at, progress_at)
        VALUES (?, ?, ?, 0, 0, ?, ?, ?) ON CONFLICT (build) DO UPDATE SET gen = excluded.gen, expected = excluded.expected, done = 0,
        status = 0, best_cell = NULL, best_q = NULL, lane = excluded.lane, created_at = excluded.created_at,
        progress_at = excluded.progress_at, sent_at = NULL, finished_at = NULL, resumes = 0, detail_at = NULL, listed_sr = NULL,
        detail_from = NULL`,
      local, gen, info.cells.size, LANE_CODE[lane], now, now)
      // the deleted scores can change the player's best standing
      if (rs === this.board.live) this.board.scope!.uids.add(build.uid)
      this.scoringMoved(rs, local, LANE_CODE[lane])
      return this.orderOf(info, this.board.job(rs, local)!)
    })
  }

  dropScores(rs: number, local: number): void {
    this.board.sql.run(`DELETE FROM s${rs} WHERE build = ?`, local)
    this.board.sql.run(`DELETE FROM x${rs} WHERE kind IN (${DEFECT.error}, ${DEFECT.overPerfect}) AND build = ?`, local)
    this.board.sql.run(`DELETE FROM w${rs} WHERE build = ?`, local)
    this.board.sql.run(`DELETE FROM d${rs} WHERE build = ?`, local)
    this.board.sql.run(`DELETE FROM n${rs} WHERE build = ?`, local)
  }

  // the cells of a ruleset off the weapons a build's card ranks on (weaponMatch.ts), scored lean on the interactive
  // lane; none when its card ranks on every weapon
  offWeaponCells(rs: number, snap: Uint8Array): Set<number> {
    const info = this.board.rulesets.get(rs)
    const ranked = info ? rankedWeapons(info.weapons, info.weaponMatch, snapshotWeapon(snap)) : null
    if (!info || !ranked) return new Set()
    return new Set([...info.cells.values()].filter((cell) => !ranked.has(cell.weaponId)).map((cell) => cell.cell))
  }

  // open bulk jobs of a ruleset (scoring), counted on j<rs>_status
  openBulkJobs(rs: number): number {
    return this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM j${rs} WHERE status = 0`)?.n ?? 0
  }

  // finishes a job without a score when its fan-out message dead-lettered
  failJob(rs: number, local: number, gen: number, now: number): boolean {
    return this.board.write(() => {
      const job = this.board.job(rs, local)
      if (!job || job.status !== JOB.scoring || job.gen !== gen) return false
      this.board.sql.run(`UPDATE j${rs} SET status = ?, finished_at = ? WHERE build = ?`, JOB.failed, now, local)
      if (rs !== this.board.live) return true
      this.scoringMoved(rs, local, job.lane)
      this.board.event(local, 'score.fail', null, { rs }, now)
      const build = this.board.build(local)
      if (build) this.board.scope!.uids.add(build.uid)
      return true
    })
  }

  // a live job started or ended outside the bulk lane also updates the build's activity row; a rescore walk's board
  // writes update the boards' version
  scoringMoved(rs: number, local: number, lane: number): void {
    if (rs === this.board.live && lane !== LANE_CODE.bulk) this.board.scope?.scoring.add(local)
  }

  // jobs with unsent orders (the queue send failed after the write)
  unsentOrders(limit = 200): JobOrder[] {
    const out: JobOrder[] = []
    for (const info of this.board.rulesets.values()) {
      for (const job of this.board.sql.all<JobRow>(`SELECT * FROM j${info.rs} WHERE status = 0 AND sent_at IS NULL LIMIT ?`, limit - out.length)) {
        out.push(job.lane === LANE_CODE.bulk ? this.offered(info, job) : this.orderOf(info, job))
      }
      if (out.length >= limit) break
    }
    return out
  }

  // jobs sent but without a result for `stallMs`, doubled for each earlier resume, so a job waits out a long outage
  // of the scorer before its last resume
  stalledJobs(now: number, stallMs: number, limit = 200): Array<{ rs: number; local: number; gen: number; resumes: number }> {
    const out: Array<{ rs: number; local: number; gen: number; resumes: number }> = []
    for (const rs of this.board.rulesets.keys()) {
      for (const job of this.board.sql.all<JobRow>(`SELECT * FROM j${rs} WHERE status = 0 AND progress_at < ?
        AND progress_at < ? - ? * (1 << MIN(resumes, 3)) LIMIT ?`, now - stallMs, now, stallMs, limit - out.length)) {
        if (job.sent_at != null) out.push({ rs, local: job.build, gen: job.gen, resumes: job.resumes })
      }
      if (out.length >= limit) break
    }
    return out
  }

  // resends a stalled job's missing cells; late results for recorded cells are ignored
  resumeJob(rs: number, local: number, gen: number, now: number): JobOrder | null {
    return this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      const job = this.board.job(rs, local)
      if (!info || !job || job.status !== JOB.scoring || job.gen !== gen) return null
      this.board.sql.run(`UPDATE j${rs} SET resumes = resumes + 1, progress_at = ?, sent_at = ? WHERE build = ?`, now, now, local)
      return this.orderOf(info, this.board.job(rs, local)!)
    }, { stage: true })
  }

  // finishes a job on its scored cells, with its missing cells recorded as errors
  abandonJob(rs: number, local: number, gen: number, reason: string, now: number): boolean {
    return this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      const job = this.board.job(rs, local)
      if (!info || !job || job.status !== JOB.scoring || job.gen !== gen) return false
      const order = this.orderOf(info, job)
      this.board.scoring.recordScores(order.cells.map((cell) => ({ rs, local, gen, cell: cell.cell, status: 'error' as const, score: null, damage: null,
        dpr: null, flags: 0, reason, weapon: info.cells.get(cell.cell)!.weaponId, stats: null, detail: null })), now)
      return true
    })
  }

  // the number of stored builds, counted on builds_state without reading the table and its snapshots
  keptBuilds(): number {
    return this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM builds WHERE state = ${STATE.active}`)!.n
  }

  // a ruleset's jobs per status, each counted on j<rs>_status
  jobCounts(rs: number): { scoring: number; scored: number; failed: number } {
    const count = (status: number) => this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM j${rs} WHERE status = ?`, status)!.n
    return { scoring: count(JOB.scoring), scored: count(JOB.scored), failed: count(JOB.failed) }
  }

  // the builds with a cell that ended in an error on a ruleset (x<rs>), lowest first
  erroredBuilds(rs: number, limit: number): number[] {
    return this.board.sql.all<{ build: number }>(`SELECT DISTINCT build FROM x${rs} WHERE kind = ? ORDER BY build LIMIT ?`, DEFECT.error, limit)
      .map((row) => row.build)
  }

  erroredCount(rs: number): number {
    return this.board.sql.first<{ n: number }>(`SELECT COUNT(DISTINCT build) AS n FROM x${rs} WHERE kind = ?`, DEFECT.error)!.n
  }

  hasOpenJobs(): boolean {
    for (const rs of this.board.rulesets.keys()) if (this.board.sql.first(`SELECT 1 FROM j${rs} WHERE status = 0 LIMIT 1`)) return true
    return false
  }
}

const laneName = (code: number): Lane => (code === 1 ? 'bulk' : 'interactive')
