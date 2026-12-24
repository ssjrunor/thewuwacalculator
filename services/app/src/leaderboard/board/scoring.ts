/*
  Author: Runor Ewhro
  description: records incoming scores: counts each cell result once per job generation, finishes complete jobs with
               their ranked cell and listing, counts defects, and applies breakdown fills. it also reads stored-score
               samples for scorer checks.
*/

import { fromQ, SCORE_FLAGS, toQ } from '../shared/score.ts'
import { SEED_LOCAL_FLOOR } from '../../platform/shared/ids.ts'
import { emptyScores, type PackedScore, readScore, writeScore } from './scorePack.ts'
import { unpackSnapshot } from '../shared/snapshotPack.ts'
import type { CellResult, RecordAck, RecordResult, RescoreRequest } from '../shared/board.ts'
import { toBase64 } from '../../platform/shared/codec.ts'
import type { BoardStore } from './store.ts'
import { snapshotWeapon, CELL_STATUS, DEFECT, JOB, rankedCell, slotsOf, STATE } from './model.ts'
import { coverPick, SAMPLE_POOL, type SampleCandidate, type SampleDraw, sampleTokens, spreadPick } from './sample.ts'

export class Scoring {
  constructor(private readonly board: BoardStore) {}

  // the lean (build, cell) pairs among these, with their job generation and snapshot, for a fill; seeded builds share
  // the board's template detail and are skipped
  leanCells(rs: number, pairs: ReadonlyArray<{ local: number; cell: number }>): Array<{ local: number; cell: number; gen: number; snap: Uint8Array }> {
    const info = this.board.rulesets.get(rs)
    if (!info) return []
    const out: Array<{ local: number; cell: number; gen: number; snap: Uint8Array }> = []
    for (const { local, cell } of pairs) {
      if (local >= SEED_LOCAL_FLOOR || !info.cells.has(cell)) continue
      const score = this.board.scoreOf(rs, local, cell)
      if (!score || !(score.flags & SCORE_FLAGS.lean)) continue
      const job = this.board.job(rs, local)
      const build = job ? this.board.build(local) : null
      if (job && build) out.push({ local, cell, gen: job.gen, snap: build.snap })
    }
    return out
  }

  // where a fill's breakdown is stored: the job's staged detail ('staged') until its R2 object is written, then the
  // object ('object'); null when the fill is stale (a newer score, or a cell that is not lean)
  fillTarget(rs: number, local: number, gen: number, cell: number): 'staged' | 'object' | null {
    const job = this.board.job(rs, local)
    if (!job || job.gen !== gen) return null
    const score = this.board.scoreOf(rs, local, cell)
    if (!score || !(score.flags & SCORE_FLAGS.lean)) return null
    const staged = job.detail_at == null && this.board.sql.first(`SELECT 1 AS x FROM d${rs} WHERE build = ? AND cell = ?`, local, cell) != null
    return staged ? 'staged' : 'object'
  }

  // records a fill: replaces the cell's staged body with `body` (omitted when its R2 object is already patched), clears
  // the lean flag, sets a missing DPR, and bumps the version for cached build pages
  filled(rs: number, local: number, gen: number, cell: number, body?: string, dpr?: number | null): boolean {
    return this.board.write(() => {
      if (this.fillTarget(rs, local, gen, cell) == null) return false
      if (body != null) this.board.sql.run(`UPDATE d${rs} SET body = ? WHERE build = ? AND cell = ?`, body, local, cell)
      const cells = this.board.scoreBlob(rs, local)!
      const score = readScore(cells, cell)!
      // a cell scored lean by replay gets its DPR from its fill
      this.board.sql.run(`INSERT INTO s${rs} (build, cells) VALUES (?, ?) ON CONFLICT (build) DO UPDATE SET cells = excluded.cells`,
        local, writeScore(cells, { ...score, dpr: score.dpr ?? dpr ?? null, flags: score.flags & ~SCORE_FLAGS.lean }))
      return true
    })
  }

  // a check's draw (leaderboard/features/rulesets/checks.ts): per cell, ok scores of active builds with a finished job, at least
  // `per` where available and at most `max`, which together cover every sequence, main echo and set count among up to
  // SAMPLE_POOL builds (sampleTokens). `cover` selects coverage over the board's cells together (spreadPick) or per
  // cell (coverPick); builds with an `avoid` echo or set are excluded because their data changed
  sampleScores(rs: number, cells: number[], { per, max, cover, avoid }: SampleDraw): { eligible: number; rows: Array<{ local: number; key: string; snap: string }> } {
    const info = this.board.rulesets.get(rs)!
    const eligible = this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM j${rs} WHERE status = ?`, JOB.scored)!.n
    const rows: Array<{ local: number; key: string; snap: string }> = []
    if (!eligible || per <= 0 || !cells.length) return { eligible, rows }
    const pool = new Map(cells.map((cell) => [cell, [] as SampleCandidate[]]))
    const consider = (build: number, snap: Uint8Array) => {
      const snapshot = unpackSnapshot(snap)
      if (snapshot.echoes.some((echo) => avoid.echoes.has(String(echo.id)) || (echo.set != null && avoid.sets.has(Number(echo.set))))) return
      const scores = this.board.scoreBlob(rs, build)
      if (!scores) return
      const tokens = sampleTokens(snapshot)
      for (const cell of cells) if (readScore(scores, cell)?.status === CELL_STATUS.ok) pool.get(cell)!.push({ local: build, tokens, snap })
    }
    if (eligible <= SAMPLE_POOL) {
      for (const hit of this.board.sql.all<{ build: number; snap: Uint8Array }>(`SELECT j.build, b.snap FROM j${rs} j JOIN builds b ON b.id = j.build
        WHERE +j.status = ? AND b.state = ? ORDER BY j.build`, JOB.scored, STATE.active)) consider(hit.build, hit.snap)
    } else {
      const span = this.board.sql.first<{ lo: number; hi: number }>(`SELECT MIN(build) AS lo, MAX(build) AS hi FROM j${rs}`)!
      const seen = new Set<number>()
      for (let probe = 0; probe < SAMPLE_POOL * 3 && seen.size < SAMPLE_POOL; probe += 1) {
        const from = span.lo + Math.floor(Math.random() * (span.hi - span.lo + 1))
        const hit = this.board.sql.first<{ build: number; snap: Uint8Array }>(`SELECT j.build, b.snap FROM j${rs} j JOIN builds b ON b.id = j.build
          WHERE j.build >= ? AND +j.status = ? AND b.state = ? ORDER BY j.build LIMIT 1`, from, JOB.scored, STATE.active)
        if (!hit || seen.has(hit.build)) continue
        seen.add(hit.build)
        consider(hit.build, hit.snap)
      }
    }
    const spread = cover === 'board' ? spreadPick(cells.map((cell) => pool.get(cell)!), per, max) : null
    cells.forEach((cell, index) => {
      const key = info.cells.get(cell)!.key
      for (const pick of spread?.[index] ?? coverPick(pool.get(cell)!, per, max)) rows.push({ local: pick.local, key, snap: toBase64(pick.snap) })
    })
    return { eligible, rows }
  }

  // records scored cells, counting each once per job generation; a repeat or a restarted job's result changes nothing,
  // except an ok result over an earlier failure. the last cell finishes the job. readers see only results on the live
  // ruleset
  recordScores(results: CellResult[], now: number, rescore: RescoreRequest[] = []): RecordResult {
    const live = this.board.live
    const hidden = live != null && results.every((result) => result.rs !== live) && rescore.every((request) => request.rs !== live)
    return this.board.write(() => {
      const acks: RecordAck[] = []
      const touched = new Map<string, Recording>()
      for (const result of results) acks.push(this.recordOne(result, now, touched))
      // stage the cells a reuse message returned for scoring, and record the reused ones in the same write
      if (rescore.length) this.board.groups.stageRescore(rescore, now)
      // each touched build's scores and job progress, written once per call for all of its cells
      for (const entry of touched.values()) {
        this.board.sql.run(`INSERT INTO s${entry.rs} (build, cells) VALUES (?, ?) ON CONFLICT (build) DO UPDATE SET cells = excluded.cells`,
          entry.local, entry.cells)
        this.board.sql.run(`UPDATE j${entry.rs} SET done = done + ?, progress_at = ? WHERE build = ?`, entry.counted, now, entry.local)
        if (entry.detailFrom !== undefined) this.board.sql.run(`UPDATE j${entry.rs} SET detail_from = ? WHERE build = ?`, entry.detailFrom, entry.local)
      }
      const finished: RecordResult['finished'] = []
      for (const { rs, local } of touched.values()) {
        const job = this.board.job(rs, local)
        if (job && job.status === JOB.scoring && job.done >= job.expected) {
          this.finalize(rs, local, now)
          finished.push({ rs, local, gen: job.gen })
        }
      }
      return { acks, finished }
    }, { stage: hidden })
  }

  private recordOne(result: CellResult, now: number, touched: Map<string, Recording>): RecordAck {
    const info = this.board.rulesets.get(result.rs)
    if (!info || !info.cells.has(result.cell)) return 'stale'
    const job = this.board.job(result.rs, result.local)
    if (!job || job.status !== JOB.scoring || job.gen !== result.gen) return 'stale'
    const status = CELL_STATUS[result.status]
    const q = result.status === 'ok' && result.score != null ? toQ(result.score) : null
    const key = `${result.rs}:${result.local}`
    const held = touched.get(key)
    const cells = held?.cells ?? this.board.scoreBlob(result.rs, result.local) ?? emptyScores(slotsOf(info))
    const existing = readScore(cells, result.cell)
    let ack: RecordAck
    if (!existing) ack = 'counted'
    else if (existing.status !== CELL_STATUS.ok && status === CELL_STATUS.ok) ack = 'upgraded'
    else return 'kept'
    const score: PackedScore = { cell: result.cell, status, q, damage: result.damage, dpr: result.dpr, flags: result.flags,
      reason: this.board.reasonCode(result.reason) }
    // a reused result references the object with its detail; other results include their own
    const detailFrom = result.detailFrom != null && result.detail == null ? this.board.rsOfId(result.detailFrom) ?? null
      : result.detail != null ? null : held?.detailFrom
    touched.set(key, { rs: result.rs, local: result.local, cells: writeScore(cells, score), counted: (held?.counted ?? 0) + (ack === 'counted' ? 1 : 0),
      detailFrom })
    this.noteDefects(result.rs, result.local, existing, score)
    if (result.stats) {
      // write a weapon's stats only when they differ, because a build's cells share a few weapons
      this.board.sql.run(`INSERT INTO w${result.rs} (build, weapon, stats) VALUES (?, ?, ?)
        ON CONFLICT (build, weapon) DO UPDATE SET stats = excluded.stats WHERE stats IS NOT excluded.stats`, result.local, result.weapon, result.stats)
    }
    if (result.cardStats) {
      // take the build's own stats from the live ruleset, or from the first result when there is none
      this.board.sql.run(`UPDATE builds SET card_stats = ? WHERE id = ? AND (? OR card_stats IS NULL)`, result.cardStats, result.local,
        result.rs === this.board.live ? 1 : 0)
    }
    if (result.detail != null) {
      this.board.sql.run(`INSERT INTO d${result.rs} (build, cell, body) VALUES (?, ?, ?)
        ON CONFLICT (build, cell) DO UPDATE SET body = excluded.body`, result.local, result.cell, result.detail)
    }
    if (result.timing) {
      const timing = result.timing
      this.board.sql.run(`INSERT INTO timings (at, rs, cell, lane, runner, status, ms, wall_ms, stages, anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        now, result.rs, result.cell, timing.lane, timing.runner, status, timing.ms, timing.wallMs, timing.stages, timing.anchorSource)
    }
    return ack
  }

  // a replaced score adjusts the health tally (x<rs>) of failed cells and scores past perfect
  noteDefects(rs: number, local: number, before: PackedScore | null, after: PackedScore): void {
    if (before?.status === CELL_STATUS.error) this.board.sql.run(`DELETE FROM x${rs} WHERE kind = ? AND build = ? AND cell = ?`, DEFECT.error, local, before.cell)
    if (before && before.flags & SCORE_FLAGS.overPerfect) this.board.sql.run(`DELETE FROM x${rs} WHERE kind = ? AND build = ? AND cell = ?`, DEFECT.overPerfect, local, before.cell)
    if (after.status === CELL_STATUS.error) this.board.sql.run(`INSERT OR REPLACE INTO x${rs} (kind, build, cell, q) VALUES (?, ?, ?, NULL)`, DEFECT.error, local, after.cell)
    if (after.flags & SCORE_FLAGS.overPerfect) this.board.sql.run(`INSERT OR REPLACE INTO x${rs} (kind, build, cell, q) VALUES (?, ?, ?, ?)`, DEFECT.overPerfect, local, after.cell, after.q)
  }

  // finish a complete job: its best cell, the build's entries, the player's standing, and the scoring notification
  private finalize(rs: number, local: number, now: number): void {
    const info = this.board.rulesets.get(rs)!
    const build = this.board.build(local)!
    const best = rankedCell(info, this.board.scores(rs, local), snapshotWeapon(build.snap))
    const isLive = rs === this.board.live
    // read the #1 build of another player before this build can replace it
    const top = isLive && best ? this.topOther(rs, build.uid) : null
    this.board.sql.run(`UPDATE j${rs} SET status = ?, finished_at = ?, best_cell = ?, best_q = ? WHERE build = ?`,
      JOB.scored, now, best?.cell ?? null, best?.q ?? null, local)
    // a job reading an earlier ruleset's object has no object to write
    this.board.sql.run(`UPDATE j${rs} SET detail_at = ? WHERE build = ? AND detail_from IS NOT NULL`, now, local)
    if (!isLive) {
      // a rolling ruleset's job changes only that ruleset's entries, which are written after its walk (list skips them); D1
      // and the events are updated at go-live
      this.board.entries.unlist(rs, local)
      this.board.entries.list(rs, local)
      return
    }
    this.board.event(local, 'score.finish', null, { rs, best: best ? best.key : null }, now)
    this.board.jobs.scoringMoved(rs, local, this.board.job(rs, local)!.lane)
    this.board.entries.relist(local)
    this.board.scope!.uids.add(build.uid)
    const listed = this.board.job(rs, local)!.listed_sr != null
    if (best && listed && top && best.q > top.q) {
      this.board.push({ op: 'notify', kind: 'dethroned', uid: top.uid, subject: this.board.gbid(top.build), build: this.board.gbid(top.build),
        actorUid: build.uid, at: now,
        data: { resonatorId: String(this.board.resonator), score: fromQ(best.q), previousScore: fromQ(top.q), byBuild: this.board.publicId(local) } })
    }
    if (build.scored_at == null) {
      this.board.sql.run(`UPDATE builds SET scored_at = ? WHERE id = ?`, now, local)
      const index = this.board.rank(rs)
      this.board.push({ op: 'notify', kind: 'scored', uid: build.uid, subject: this.board.gbid(local), build: this.board.gbid(local), actorUid: null, at: now,
        data: { resonatorId: String(this.board.resonator), score: best ? fromQ(best.q) : null,
          rank: listed && best ? index.rank(0, { seq: null, region: null }, best.q) : null, total: index.total(0) } })
    }
  }

  // the board's #1 entry when it belongs to another player
  private topOther(rs: number, uid: number): { build: number; q: number; uid: number } | null {
    const rows = this.board.sql.all<{ build: number; ns: number; uid: number }>(`SELECT e.build, e.ns, b.uid FROM e${rs} e
      JOIN builds b ON b.id = e.build WHERE e.facet = 0 ORDER BY e.ns, e.build LIMIT 2`)
    const max = rows[0]?.ns
    const other = rows.find((row) => row.ns === max && row.uid !== uid)
    return other ? { build: other.build, q: -other.ns, uid: other.uid } : null
  }

  // a ruleset's failed cells, and the count of scores past the perfect build with the highest few (x<rs>)
  scoreDefects(rs: number, top = 5): { errorRows: number; over: number; overTop: Array<{ build: number; cell: number; q: number }> } {
    const count = (kind: number) => this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM x${rs} WHERE kind = ?`, kind)!.n
    return {
      errorRows: count(DEFECT.error),
      over: count(DEFECT.overPerfect),
      overTop: this.board.sql.all<{ build: number; cell: number; q: number }>(`SELECT build, cell, q FROM x${rs} WHERE kind = ?
        ORDER BY q DESC LIMIT ?`, DEFECT.overPerfect, top),
    }
  }
}


// a build's scores while one recordScores call adds its cells, written once at the end
interface Recording {
  rs: number
  local: number
  cells: Uint8Array
  counted: number
  // the ruleset whose detail object the job reads (a reused result's detailFrom), null for the job's own object,
  // undefined when the results did not report it
  detailFrom?: number | null
}
