/*
  Author: Runor Ewhro
  description: a board's background work (BoardWork, created by BoardDO.ts): when its alarm runs, the passes each
               alarm makes (detail objects to R2, the outbox to D1, rollout and rescore walks, staged groups, resends
               and resumes), its heavy background steps, the scoring messages it sends, and the rollout budget it asks
               the governor for.
*/

import type { ApiEnv } from '../../env.ts'
import { applyOutbox } from '../db/projections.ts'
import { formatBuildId, parseBuildId } from '../../platform/shared/ids.ts'
import type { GroupMessage, JobMessage, ReuseMessage, ScoreMessage } from '../shared/messages.ts'
import { heavyStep, heavyWait, measured, StepSizer } from './pace.ts'
import type { BoardStore } from './store.ts'
import type { JobOrder } from '../shared/board.ts'
import { gzipJson, toBase64 } from '../../platform/shared/codec.ts'
import type { CellDetail, DetailObject } from '../shared/detail.ts'
import { detailKey, detailPrefix } from '../shared/r2.ts'
import { type BoardBudget, type BoardReport, governorOf, IDLE_BUDGET, REPORT_MS } from '../shared/governor.ts'
import { GROUP_WAIT_MS, WALKS } from './model.ts'
import type { Fills } from './fills.ts'

// resend a job's missing cells after this long without a result
export const STALL_MS = 30 * 60_000
// resumes before a job finishes on its scored cells
const MAX_RESUMES = 3
// outbox ops per D1 batch (each op is up to five statements; a batch takes at most a few hundred)
const OUTBOX_BATCH = 120
// delay before the alarm after a write that left pending work
export const SOON_MS = 50
// alarm interval while jobs are open
const WATCH_MS = 60_000
// detail objects of an ended ruleset deleted per alarm
const PURGE_SLICE = 500
// age of a stale mark from a written seed batch at which the alarm writes the entries (the tool stopped before
// marking the batch complete)
const SEED_QUIET_MS = 60_000
// builds staged per entry rebuild step (store.rebuildEntries; a sort step copies SORT_ROWS entries)
const REBUILD_STEP_BUILDS = 5_000
// players rechecked per go-live step (store.standingsSlice)
const STANDINGS_SLICE = 2_000
// builds sent to D1 again per step (store.standings.resendSlice), each a few outbox ops
const RESEND_SLICE = 500
// scored builds whose ranked cell is selected again per step (store.rankSlice)
const RANK_SLICE = 1_000
// maximum random delay added before a board that missed its heavy-step turn retries, which spreads the retries of
// waiting boards
const TURN_JITTER_MS = 250

// rows of a retired ruleset's tables deleted per step (store.catalog.retireSlice)
const RETIRE_SLICE = 5_000
// timings pruned per step (store.groups.pruneTimings)
const PRUNE_SLICE = 10_000

interface BackgroundTask {
  name: string
  // the step's starting size in rows, which follows the step's measured length (pace.ts StepSizer); null for a step
  // of fixed size
  rows: number | null
  wants: (store: BoardStore, now: number) => boolean
  step: (store: BoardStore, now: number, rows: number) => void
}

// the board's heavy background tasks, most urgent first, each with a check (wants) and one bounded step (step). an
// alarm runs at most one, on this isolate's heavy-step turn (pace.ts), after the player-facing work (outbox, detail
// objects, scoring messages)
const BACKGROUND: BackgroundTask[] = [
  // after a go-live: recheck every player's best build on the live ruleset
  { name: 'standings', rows: STANDINGS_SLICE, wants: (store) => store.standings.standingsPending(), step: (store, _now, rows) => { store.standings.standingsSlice(rows) } },
  // after D1 or the board was restored: send every row D1 stores from this board
  { name: 'resend', rows: RESEND_SLICE, wants: (store) => store.standings.resending(), step: (store, now, rows) => { store.standings.resendSlice(rows, now) } },
  // at the end of a rollout's walk its entries are written by the rebuild below, which ends the deferral
  { name: 'deferred', rows: null, wants: (store) => store.rebuild.deferralsDue().length > 0, step: (store) => { store.rebuild.endDeferrals() } },
  // select each scored build's ranked cell again after the ranking rule or a ruleset's weapon match changes
  { name: 'rank', rows: RANK_SLICE, wants: (store) => store.entries.rankPending(), step: (store, _now, rows) => { store.entries.rankSlice(rows) } },
  { name: 'entries', rows: REBUILD_STEP_BUILDS, wants: (store, now) => entriesDue(store, now), step: (store, _now, rows) => { store.rebuild.rebuildEntries(1, rows) } },
  { name: 'timings', rows: PRUNE_SLICE, wants: (store, now) => store.groups.timingsToPrune(now), step: (store, now, rows) => { store.groups.pruneTimings(now, rows) } },
  // last: empty and drop the tables of rulesets that ended
  { name: 'retire', rows: RETIRE_SLICE, wants: (store) => store.catalog.retiring(), step: (store, _now, rows) => { store.catalog.retireSlice(rows) } },
]

// rebuild a stale board's entries once its seed batch is complete or idle
function entriesDue(store: BoardStore, now: number): boolean {
  const stale = store.rebuild.entriesStaleSince()
  return stale != null && stale + SEED_QUIET_MS <= now
}
// a queue send takes 256 KB of messages; the limit here leaves room for the queue's per-message overhead
const SEND_BATCH_BYTES = 240_000

// the bindings a board uses
export type BoardEnv = Pick<ApiEnv, 'DB' | 'LB_DATA' | 'SCORE_QUEUE' | 'SCORE_BULK_QUEUE' | 'LOCAL_SCORER_URL' | 'GROUP_WAIT_MS' | 'SCORER' | 'STATUS' | 'BACKUPS' | 'GOVERNOR'>

export class BoardWork {
  // the rollout budget from the governor (leaderboard/shared/governor.ts), and when it was last asked
  budget: BoardBudget = IDLE_BUDGET
  private budgetAt = 0
  private readonly sizer = new StepSizer()
  // the thread time and D1 batches since the last report
  meter = { since: Date.now(), busyMs: 0, d1Batches: 0, d1Ms: 0, d1Errors: 0 }

  constructor(private readonly env: BoardEnv, private readonly storage: DurableObjectStorage, private readonly fills: Fills) {}

  // an alarm's work after the catalog sync: player-facing passes on every alarm, each bounded (a slice of builds, a
  // batch of ops or objects), then the most urgent heavy step when this isolate has a free turn
  async run(store: BoardStore): Promise<void> {
    await this.governed(store)
    await this.flushDetail(store)
    await this.fills.wantedSlice(store)
    await this.flushOutbox(store)
    await this.rollOut(store)
    await this.sendGroups(store)
    await this.purgeDetail(store)
    await this.sweep(store, Date.now())
    // then run the most urgent heavy step, when this isolate has a free turn
    const now = Date.now()
    const task = BACKGROUND.find((candidate) => candidate.wants(store, now))
    if (task) {
      const rows = task.rows == null ? 0 : this.sizer.rows(task.name, task.rows)
      const ms = await heavyStep(now, () => task.step(store, now, rows), this.budget.duty)
      if (ms != null) {
        this.meter.busyMs += ms
        if (task.rows != null) this.sizer.measured(task.name, task.rows, rows, ms, this.budget.stepMs)
      }
    }
    await this.flushOutbox(store)
    await this.wake(store)
  }

  // sends the board's job orders to the scorer's queues
  async send(store: BoardStore | null, orders: JobOrder[]): Promise<void> {
    if (!orders.length || !store) return
    // bulk work without a reuse offer is staged and sent as groups; reuse offers and new builds' jobs are sent
    // immediately, one message per job
    const staged = orders.filter((order) => order.lane === 'bulk' && !order.reuse)
    const direct = orders.filter((order) => !(order.lane === 'bulk' && !order.reuse))
    for (const lane of ['interactive', 'bulk'] as const) {
      const messages: ScoreMessage[] = []
      for (const order of direct.filter((entry) => entry.lane === lane)) {
        const build = store.build(order.local)
        if (!build) continue
        const snap = toBase64(build.snap)
        if (order.reuse && lane === 'bulk') {
          // the whole job in one message; the scorer reuses the cells it can and returns the rest to be scored in groups
          messages.push({ k: 'r', res: store.resonator, local: order.local, gen: order.gen, rs: order.rs, rid: order.rulesetId,
            from: order.reuse.from, fid: order.reuse.fromId, ...(order.reuse.detailId !== order.reuse.fromId ? { did: order.reuse.detailId } : {}),
            lane: 'bulk', snap, cells: order.cells,
            old: order.reuse.old.map((cell) => ({ ...cell, stats: cell.stats ? toBase64(cell.stats) : null })) } satisfies ReuseMessage)
          continue
        }
        // send a new build's interactive cells as one job message, scored in parallel on the scoring pool (leaderboard/scorer/jobs.ts
        // scoreJob, leaderboard/scorer/pool.ts); cells off its ranked weapons are scored lean
        const off = store.jobs.offWeaponCells(order.rs, build.snap)
        messages.push({ k: 'j', res: store.resonator, local: order.local, gen: order.gen, rs: order.rs, rid: order.rulesetId, snap,
          cells: order.cells.map((cell) => ({ cell: cell.cell, key: cell.key, ...(off.has(cell.cell) ? { lean: 1 as const } : {}) })),
          ...(order.rs === (store.liveRs ?? order.rs) ? { cs: 1 as const } : {}) } satisfies JobMessage)
      }
      await sendAll(lane === 'bulk' ? this.env.SCORE_BULK_QUEUE ?? this.env.SCORE_QUEUE : this.env.SCORE_QUEUE, messages)
    }
    store.jobs.markSent(direct, Date.now())
    if (staged.length) {
      store.groups.stage(staged, Date.now())
      await this.sendGroups(store)
    }
  }

  // the wait of staged cells for more builds of their program: GROUP_WAIT_MS, else the store's default, shortened to
  // the governor's during a rollout it runs
  private groupWait(): number {
    const value = Number(this.env.GROUP_WAIT_MS)
    const configured = this.env.GROUP_WAIT_MS != null && Number.isFinite(value) && value >= 0 ? value : GROUP_WAIT_MS
    return this.budget.groupWaitMs == null ? configured : Math.min(configured, this.budget.groupWaitMs)
  }

  // send staged bulk cells as group messages: full groups at once, partial ones after a wait (store.cutGroups)
  async sendGroups(store: BoardStore, flush = false): Promise<void> {
    const queue = this.env.SCORE_BULK_QUEUE ?? this.env.SCORE_QUEUE
    for (;;) {
      const groups = store.groups.cutGroups(Date.now(), this.groupWait(), flush)
      if (!groups.length) return
      const messages: GroupMessage[] = groups.map((group) => ({ k: 'g', res: store.resonator, rs: group.rs, rid: group.rulesetId,
        cell: group.cell, key: group.key, lane: 'bulk',
        builds: group.builds.flatMap((entry) => {
          const build = store.build(entry.local)
          return build ? [{ local: entry.local, gen: entry.gen, snap: toBase64(build.snap), ...(entry.cs ? { cs: 1 as const } : {}) }] : []
        }) }))
      await sendAll(queue, messages.filter((message) => message.builds.length))
    }
  }

  // schedules the board's alarm soon when work is pending
  async wake(store: BoardStore | null): Promise<void> {
    if (!store) return
    const now = Date.now()
    const pending = store.standings.outbox(1).length > 0 || store.details.pendingDetail(1).length > 0 || store.walker.hasRolloutWork(this.budget.openJobs)
      || store.details.detailPurges().length > 0
      || this.fills.waiting
    // heavy work waits for this isolate's next turn (pace.ts), and a stale board's entries for its seed's quiet window
    const background = BACKGROUND.some((task) => task.wants(store, now))
    const stale = store.rebuild.entriesStaleSince()
    const staged = store.groups.stagedSince()
    const at = Math.min(pending ? now + SOON_MS : Infinity,
      background ? now + Math.max(SOON_MS, heavyWait(now)) + Math.floor(Math.random() * TURN_JITTER_MS) : Infinity,
      staged != null ? Math.max(now + SOON_MS, staged + this.groupWait()) : Infinity,
      store.jobs.hasOpenJobs() ? Date.now() + WATCH_MS : Infinity, stale != null ? stale + SEED_QUIET_MS : Infinity)
    if (at === Infinity) return
    const current = await this.storage.getAlarm()
    if (current == null || current > at) await this.storage.setAlarm(at)
  }

  // asks the governor for this board's budget while the board has rollout work (a rolling ruleset, a walk, a
  // standings recheck, retired tables), at most every REPORT_MS, with a report of its state; idle otherwise. without
  // an answer from the governor the last budget stays
  private async governed(store: BoardStore): Promise<void> {
    const governor = governorOf(this.env)
    if (!governor) return
    const now = Date.now()
    const rolling = store.activeRulesets().filter((info) => info.rs !== store.liveRs).map((info) => info.rs)
    const walking = WALKS.flatMap((kind) => Object.keys(store.walker.walks(kind)).map(Number))
    const standings = store.standings.standingsPending()
    const retiring = store.catalog.retiring()
    if (!rolling.length && !walking.length && !standings && !retiring) {
      this.budget = IDLE_BUDGET
      return
    }
    if (now - this.budgetAt < REPORT_MS) return
    this.budgetAt = now
    const report = this.reportOf(store, now, [...new Set([...rolling, ...walking])], rolling, { standings, retiring })
    try {
      this.budget = await governor.report(report)
    } catch (error) {
      console.error('rollout governor did not answer', store.resonator, error)
    }
  }

  // the board's state since its last report; the meter starts again
  private reportOf(store: BoardStore, now: number, open: number[], rolling: number[], flags: { standings: boolean; retiring: boolean }): BoardReport {
    let stalest: number | null = null
    let count = 0
    for (const rs of open) {
      if (!store.ruleset(rs)) continue
      count += store.jobs.openBulkJobs(rs)
      const at = store.sql.first<{ at: number | null }>(`SELECT MIN(progress_at) AS at FROM j${rs} WHERE status = 0`)?.at ?? null
      if (at != null && (stalest == null || at < stalest)) stalest = at
    }
    const done = rolling.reduce((sum, rs) => {
      const counts = store.jobs.jobCounts(rs)
      return sum + counts.scored + counts.failed
    }, 0)
    const meter = this.meter
    this.meter = { since: now, busyMs: 0, d1Batches: 0, d1Ms: 0, d1Errors: 0 }
    return { resonator: store.resonator, open: count, oldestMs: stalest == null ? 0 : Math.max(0, now - stalest), done,
      busyMs: meter.busyMs, spanMs: Math.max(1, now - meter.since), outbox: store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`)!.n,
      d1Batches: meter.d1Batches, d1Ms: meter.d1Ms, d1Errors: meter.d1Errors, ...flags }
  }

  // write each finished job's staged detail as one R2 object
  async flushDetail(store: BoardStore): Promise<void> {
    for (const pending of store.details.pendingDetail(25)) {
      const info = store.ruleset(pending.rs)
      if (!info) continue
      const staged = store.details.stagedDetail(pending.rs, pending.local)
      const buildId = formatBuildId({ resonator: store.resonator, local: pending.local })
      const object: DetailObject = { v: 1, rulesetId: info.id, buildId, gen: pending.gen, cells: {} }
      for (const [cell, body] of staged) object.cells[info.cells.get(cell)!.key] = JSON.parse(body) as CellDetail
      await this.env.LB_DATA.put(detailKey(info.id, store.resonator, buildId), await gzipJson(object),
        { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } })
      store.details.detailWritten(pending.rs, pending.local, pending.gen, Date.now())
    }
  }

  // delete an ended ruleset's detail objects on this board, a slice per alarm
  private async purgeDetail(store: BoardStore): Promise<void> {
    const [id] = store.details.detailPurges()
    if (id == null) return
    const after = store.details.detailPurgeAfter()
    const listed = await this.env.LB_DATA.list({ prefix: detailPrefix(id, store.resonator), limit: PURGE_SLICE, ...(after ? { startAfter: after } : {}) })
    // skip an object that a later ruleset's job reads (a rollout reused every cell of that build)
    const locals = listed.objects.map((object) => parseBuildId(object.key.slice(object.key.lastIndexOf('/') + 1).replace(/\.json\.gz$/, ''))?.local ?? -1)
    const readers = store.details.detailReaders(id, locals.filter((local) => local >= 0))
    const doomed = listed.objects.filter((_, index) => !readers.has(locals[index])).map((object) => object.key)
    if (doomed.length) await this.env.LB_DATA.delete(doomed)
    if (!listed.truncated) store.details.detailPurged(id)
    else if (listed.objects.length) store.details.detailPurgeProgress(listed.objects.at(-1)!.key)
  }

  // sends the outbox to D1 in batches, as many per pass as the budget allows, timing each for the governor
  async flushOutbox(store: BoardStore): Promise<void> {
    for (let round = 0; round < this.budget.outboxRounds; round += 1) {
      const ops = store.standings.outbox(OUTBOX_BATCH)
      if (!ops.length) return
      const started = Date.now()
      let applied: number
      try {
        applied = await applyOutbox(this.env.DB, String(store.resonator), ops, Date.now())
      } catch (error) {
        this.meter.d1Errors += 1
        throw error
      } finally {
        this.meter.d1Batches += 1
        this.meter.d1Ms += Date.now() - started
      }
      store.standings.outboxApplied(applied)
    }
  }

  // a rolling-out ruleset walks the board a slice per alarm; its jobs are scoring once the walk has passed every build
  // under the budget's open jobs, with each slice's size following its measured length
  async rollOut(store: BoardStore): Promise<void> {
    for (const info of store.activeRulesets()) {
      if (info.rs === store.liveRs) continue
      const orders = await this.slice('fanout', () => store.walker.fanOutSlice(info.rs, this.sliceRows('fanout'), Date.now(), this.budget.openJobs).orders)
      await this.send(store, orders)
    }
    await this.walk(store)
  }

  // a rescore of every build and a seed batch's unscored builds walk the board in slices, as a rollout does
  async walk(store: BoardStore): Promise<void> {
    for (const kind of WALKS) {
      for (const rs of Object.keys(store.walker.walks(kind)).map(Number)) {
        await this.send(store, await this.slice('walk', () => store.walker.walkSlice(kind, rs, this.sliceRows('walk'), Date.now(), this.budget.openJobs)))
      }
    }
  }

  // builds one walk slice admits: the budget's slice, smaller when slices of that size ran past the step time
  sliceRows(kind: string): number {
    return Math.min(this.budget.slice, this.sizer.rows(kind, this.budget.slice))
  }

  // one walk slice, timed for its next size and the report
  private async slice(kind: string, work: () => JobOrder[]): Promise<JobOrder[]> {
    const rows = this.sliceRows(kind)
    const { result, ms } = await measured(work)
    this.meter.busyMs += ms
    if (result.length) this.sizer.measured(kind, this.budget.slice, rows, ms, this.budget.stepMs)
    return result
  }

  // sends unsent orders and resumes stalled jobs, finishing them on their scored cells after MAX_RESUMES. local dev
  // never finishes a stalled job, because a restart drops its queue, and skips this pass while its node scorer is
  // busy
  async sweep(store: BoardStore, now: number, stallMs = STALL_MS): Promise<{ unsent: number; resumed: number; abandoned: number }> {
    const report = { unsent: 0, resumed: 0, abandoned: 0 }
    const unsent = store.jobs.unsentOrders()
    await this.send(store, unsent)
    report.unsent = unsent.length
    if (this.env.LOCAL_SCORER_URL && await localScorerBusy(this.env.LOCAL_SCORER_URL)) return report
    const orders: JobOrder[] = []
    for (const job of store.jobs.stalledJobs(now, stallMs)) {
      if (job.resumes >= MAX_RESUMES && !this.env.LOCAL_SCORER_URL) {
        if (store.jobs.abandonJob(job.rs, job.local, job.gen, 'stalled', now)) report.abandoned += 1
        continue
      }
      const order = store.jobs.resumeJob(job.rs, job.local, job.gen, now)
      if (order) orders.push(order)
    }
    await this.send(store, orders)
    report.resumed = orders.length
    return report
  }
}

async function localScorerBusy(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/health`)
    if (!response.ok) return true
    const health = await response.json().catch(() => ({})) as { busy?: number; waiting?: Record<string, number> }
    const waiting = Object.values(health.waiting ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
    return (Number(health.busy) || 0) > 0 || waiting > 0
  } catch {
    // skip resuming jobs while the scorer is down because it would queue duplicate work
    return true
  }
}

// send messages in batches within the queue's limits: at most 100 messages and about 240 KB of bodies each
async function sendAll(queue: Queue, messages: ScoreMessage[]): Promise<void> {
  let batch: ScoreMessage[] = []
  let bytes = 0
  for (const message of messages) {
    const size = JSON.stringify(message).length + 100
    if (batch.length && (batch.length >= 100 || bytes + size > SEND_BATCH_BYTES)) {
      await queue.sendBatch(batch.map((body) => ({ body })))
      batch = []
      bytes = 0
    }
    batch.push(message)
    bytes += size
  }
  if (batch.length) await queue.sendBatch(batch.map((body) => ({ body })))
}
