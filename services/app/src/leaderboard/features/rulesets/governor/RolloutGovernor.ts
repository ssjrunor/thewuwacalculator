/*
  Author: Runor Ewhro
  description: the rollout governor, one Durable Object for the service: runs each rollout as a scheduled window from
               its announcement to its cleanup (phases.ts), sets every board's budget from their reports (control.ts),
               updates the players' notice and its progress, alerts staff, and records the run (rollout_runs).
*/

// a tick every TICK_MS advances the run: it starts the window at its time, begins the rollout once the notice has
//   spread, counts progress, goes live as soon as every board finished (without waiting for the hourly upkeep), waits
//   for the standings and D1 to finish before players return, then follows the boards' cleanup
// boards request their budget in their alarms (report); the scorer reports refused deliveries and errors (scorer)
// a failed step is logged on the run and tried again at the next tick; only a finished go-live or staff (the
//   background and abort routes) reopen the window

import { DurableObject } from 'cloudflare:workers'
import type { NoticeRollout } from '@app/contract/api'
import type { ApiEnv } from '../../../../env.ts'
import { type BoardBudget, type BoardReport, IDLE_BUDGET, type ScorerReport } from '../../../shared/governor.ts'
import { freshServiceRecord, frozen, storeServiceRecord, upcomingNotice } from '../../../../platform/shared/status.ts'
import { boardOf } from '../../../shared/stubs.ts'
import { postWebhook } from '../../../../platform/clients/alerts.ts'
import { HttpError } from '../../../../platform/http/envelope.ts'
import { getRuleset, liveRulesetId, rulesetResonators } from '../../../db/rulesets.ts'
import { getRollout } from '../../../db/rollouts.ts'
import { finishedRuns, putRunStatement } from '../../../db/rolloutRuns.ts'
import { STALL_MS } from '../../../board/alarm.ts'
import { changed, type StatusChange } from '../../../../platform/features/service/routes.ts'
import { report as alertProblems } from '../../upkeep/watch.ts'
import { rolledOut, rulesetJobs } from '../../upkeep/boards.ts'
import { beginRollout, endRollout, goLive, systemRolloutAudit } from '../rollouts.ts'
import { type BoardControl, budgetOf, decide, firstControl, type BoardInput } from './control.ts'
import {
  ABORTABLE, ALERT, emptyProgress, estimateOf, FINISHED, GOVERNED, IN_WINDOW, NOTICE, progressed, type Phase, type Run,
  type RunView, type ScheduleRequest, windowFor,
} from './phases.ts'

const TICK_MS = 15_000
// how often the notice's progress is written to kv, and the run to D1 between phase changes
const PROGRESS_MS = 30_000
const RECORD_MS = 5 * 60_000
const OVERRUN_REPEAT_MS = 30 * 60_000
const FLOOR_ALERT_MS = 10 * 60_000
const SPREAD_MS = 60_000
// changes left for D1 over every board at which players come back; the rest drain in the background
const REOPEN_OUTBOX = 100
// bottleneck changes stored on a run
const BOTTLENECKS_KEPT = 200

export type GovernorAction = 'pause' | 'resume' | 'background' | 'abort'

export class RolloutGovernor extends DurableObject<ApiEnv> {
  // the latest report of each board since the last tick, the last one stored for the staff view, and finished jobs at the
  // previous tick
  private reports = new Map<number, BoardReport>()
  private lastReports = new Map<number, BoardReport & { at: number }>()
  private lastDone = new Map<number, number>()
  private scorerSince: { overloaded: Map<number, number>; failed: Map<number, number>; errors: number } = { overloaded: new Map(), failed: new Map(), errors: 0 }
  private progressAt = 0

  private sql<T>(query: string, ...binds: unknown[]): T[] {
    return this.ctx.storage.sql.exec(query, ...binds).toArray() as T[]
  }

  private stored<T>(key: string): T | null {
    this.sql(`CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`)
    const [row] = this.sql<{ v: string }>(`SELECT v FROM state WHERE k = ?`, key)
    return row ? JSON.parse(row.v) as T : null
  }

  private store(key: string, value: unknown): void {
    this.sql(`CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`)
    this.sql(`INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, key, JSON.stringify(value))
  }

  private get run(): Run | null {
    return this.stored<Run>('run')
  }

  private set run(run: Run | null) {
    this.store('run', run)
  }

  private get controls(): Map<number, BoardControl> {
    return new Map(this.stored<Array<[number, BoardControl]>>('controls') ?? [])
  }

  private set controls(controls: Map<number, BoardControl>) {
    this.store('controls', [...controls])
  }

  // staff

  // schedules a rollout: announced now for a later start, or started now. a window opens read-only and begins the
  // rollout once its notice has spread; a background run begins at once beside open boards
  async schedule(request: ScheduleRequest): Promise<RunView> {
    const current = this.run
    if (current && !FINISHED.has(current.phase)) throw new HttpError('duplicate', `the rollout of ${current.rulesetId} is ${current.phase}`)
    const now = Date.now()
    const estimateMs = await this.estimate()
    const startsAt = request.at != null && request.at > now ? request.at : now
    const run: Run = {
      rulesetId: request.rulesetId, profile: request.background ? 'background' : 'window', paused: false,
      force: request.force, keep: request.keep, startedBy: request.startedBy, scheduledAt: now, startsAt,
      windowMs: request.windowMs ?? windowFor(estimateMs), estimateMs, phase: startsAt > now ? 'scheduled' : 'starting',
      phases: {}, noticeId: null, spreadUntil: null, began: null, progress: emptyProgress(), doneAtBegin: null, peakRate: 0,
      bottleneck: 'none', bottlenecks: [], overloaded: 0, d1PeakMs: 0, overrunAlertAt: null, error: null, recordedAt: 0,
    }
    run.phases[run.phase] = now
    this.controls = new Map()
    this.reports.clear()
    this.lastDone.clear()
    if (run.phase === 'scheduled') {
      const notice = await this.notice(run, { action: 'announce', mode: run.profile === 'window' ? 'read_only' : 'open', message: NOTICE.planned,
        startsAt, endsAt: startsAt + run.windowMs, parts: ['leaderboard'] })
      run.noticeId = notice?.id ?? null
    }
    await this.record(run, now, true)
    this.run = run
    await this.tick()
    return this.view()
  }

  // pause or resume the run's admission, move a window to the background (players come back, scoring goes on), or
  // abort it before go-live
  async control(rulesetId: string, action: GovernorAction): Promise<RunView> {
    const run = this.run
    if (!run || run.rulesetId !== rulesetId || FINISHED.has(run.phase)) throw new HttpError('not_found', `no rollout of ${rulesetId} is running`)
    const now = Date.now()
    if (action === 'pause' || action === 'resume') {
      run.paused = action === 'pause'
    } else if (action === 'background') {
      if (run.profile === 'background') throw new HttpError('bad_request', 'the rollout already runs in the background')
      run.profile = 'background'
      // the window's notice stays up with its progress while the service opens
      if (run.noticeId) {
        await this.notice(run, { action: 'update', mode: 'open', message: NOTICE.background })
      }
      // budgets restart inside the background bounds
      this.controls = new Map([...this.controls].map(([resonator, control]) => [resonator, { ...firstControl('background'), outboxRounds: control.outboxRounds }]))
    } else {
      if (!ABORTABLE.has(run.phase)) throw new HttpError('bad_request', `the rollout of ${rulesetId} is ${run.phase}: the new ruleset is already live`)
      if (run.began) await endRollout(this.env, rulesetId, systemRolloutAudit(this.env.DB, rulesetId, now), now).catch((error: unknown) => {
        if (!(error instanceof HttpError && error.code === 'not_found')) throw error
      })
      if (run.noticeId) await this.notice(run, { action: 'end', message: NOTICE.aborted })
      await this.alert(ALERT.aborted(run))
      this.enter(run, 'aborted', now)
    }
    await this.record(run, now, true)
    this.run = run
    return this.view()
  }

  // the staff view of the rollout
  async view(): Promise<RunView> {
    const controls = this.controls
    const boards = [...new Set([...controls.keys(), ...this.lastReports.keys()])].sort((a, b) => a - b).map((resonator) => {
      const control = controls.get(resonator)
      const report = this.lastReports.get(resonator)
      return { resonator, openJobs: control?.openJobs ?? 0, outboxRounds: control?.outboxRounds ?? 0, reason: control?.reason ?? null,
        open: report?.open ?? null, duty: report ? Math.round(report.busyMs / Math.max(1, report.spanMs) * 100) / 100 : null,
        oldestMs: report?.oldestMs ?? null, standings: report?.standings ?? null, at: report?.at ?? null }
    })
    return { run: this.run, boards, now: Date.now() }
  }

  // boards and the scorer

  // a board's report, answered with its budget: the run's while it runs a governed phase, idle otherwise
  async report(report: BoardReport): Promise<BoardBudget> {
    const now = Date.now()
    this.reports.set(report.resonator, report)
    this.lastReports.set(report.resonator, { ...report, at: now })
    const run = this.run
    if (!run || !GOVERNED.has(run.phase)) return IDLE_BUDGET
    return budgetOf(run.profile, this.controls.get(report.resonator) ?? firstControl(run.profile), run.paused)
  }

  async scorer(report: ScorerReport): Promise<void> {
    for (const [field, counts] of [['overloaded', report.overloaded], ['failed', report.failed]] as const) {
      for (const [resonator, count] of Object.entries(counts)) {
        const map = this.scorerSince[field]
        map.set(Number(resonator), (map.get(Number(resonator)) ?? 0) + count)
      }
    }
    this.scorerSince.errors += report.errors
  }

  // the clock

  async alarm(): Promise<void> {
    await this.tick()
  }

  // moves the run one step and sets the next alarm
  async tick(): Promise<void> {
    const run = this.run
    if (!run || run.phase === 'done' || run.phase === 'aborted') return
    const now = Date.now()
    // a frozen service (a restore) moves nothing, the rollout included
    if (await frozen(this.env, now)) {
      await this.ctx.storage.setAlarm(now + TICK_MS)
      return
    }
    try {
      await this.step(run, now)
      run.error = null
    } catch (error) {
      run.error = error instanceof Error ? error.message : String(error)
      console.error('rollout governor step failed', run.rulesetId, run.phase, error)
    }
    if (GOVERNED.has(run.phase)) await this.steer(run, now)
    await this.overrun(run, now)
    await this.record(run, now, false)
    this.run = run
    if (FINISHED.has(run.phase) && run.phase !== 'cleanup') return
    await this.ctx.storage.setAlarm(run.phase === 'scheduled' ? Math.min(run.startsAt, now + 5 * 60_000) : now + TICK_MS)
  }

  private async step(run: Run, now: number): Promise<void> {
    switch (run.phase) {
      case 'scheduled':
        if (now >= run.startsAt) {
          this.enter(run, 'starting', now)
          await this.step(run, now)
        }
        return
      case 'starting':
        return this.start(run, now)
      case 'scoring':
      case 'settling':
      case 'held':
        return this.score(run, now)
      case 'flipping':
        await goLive(this.env, run.rulesetId, now)
        this.enter(run, 'after', now)
        return
      case 'after':
        return this.settleAfter(run, now)
      case 'cleanup':
        return this.cleanup(run, now)
    }
  }

  // opens the window's notice, waits for it to spread, then begins the rollout; a rollout that cannot begin ends the run
  private async start(run: Run, now: number): Promise<void> {
    if (run.spreadUntil == null) {
      const mode = run.profile === 'window' ? 'read_only' : 'open'
      const notice = await this.notice(run, { action: 'start', mode, message: NOTICE.planned, endsAt: now + run.windowMs, parts: ['leaderboard'] })
      run.noticeId = notice?.id ?? run.noticeId
      run.spreadUntil = now + (run.profile === 'window' ? this.spreadMs() : 0)
    }
    if (now < run.spreadUntil) return
    try {
      run.began = await beginRollout(this.env, run.rulesetId, { force: run.force, keep: run.keep },
        systemRolloutAudit(this.env.DB, run.rulesetId, now), run.startedBy, now)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.alert(ALERT.failedToBegin(run, message))
      if (run.noticeId) await this.notice(run, { action: 'end', message: NOTICE.aborted })
      run.error = message
      this.enter(run, 'aborted', now)
      return
    }
    // carried boards finish at install; the rest count from here
    const totals = await rulesetJobs(this.env, run.rulesetId, { force: false }).catch(() => null)
    if (totals) {
      run.doneAtBegin = totals.scored + totals.failed
      run.progress = progressed(emptyProgress(), run.doneAtBegin, totals.builds, now)
    }
    await this.alert(ALERT.began(run))
    this.enter(run, 'scoring', now)
  }

  // counts the rollout's jobs: scoring, settling while boards write their entries, held on errors, and go-live once
  // every board finished. a ruleset staff activated by hand, or a rollout cancelled outside the governor, also
  // advances the run
  private async score(run: Run, now: number): Promise<void> {
    const [ruleset, rollout] = await Promise.all([getRuleset(this.env.DB, run.rulesetId), getRollout(this.env.DB, run.rulesetId)])
    if (ruleset?.status === 'live') {
      this.enter(run, 'after', now)
      return
    }
    if (rollout?.status === 'cancelled') {
      if (run.noticeId) await this.notice(run, { action: 'end', message: NOTICE.aborted })
      this.enter(run, 'aborted', now)
      return
    }
    const totals = await rulesetJobs(this.env, run.rulesetId, { force: false })
    const done = totals.scored + totals.failed
    run.doneAtBegin ??= done
    run.progress = progressed(run.progress, done, totals.builds, now)
    run.peakRate = Math.max(run.peakRate, run.progress.rate)
    if (now - this.progressAt >= PROGRESS_MS) await this.writeProgress(run, now)
    if (rolledOut(totals)) {
      if (totals.errored > 0) {
        if (run.phase !== 'held') {
          this.enter(run, 'held', now)
          await this.alert(ALERT.held(run, totals.errored))
          if (run.noticeId) await this.notice(run, { action: 'update', message: NOTICE.held })
        }
        return
      }
      this.enter(run, 'flipping', now)
      await this.step(run, now)
      return
    }
    const next: Phase = totals.scoring === 0 && totals.installed === totals.boards && totals.settled < totals.boards ? 'settling' : 'scoring'
    if (run.phase !== next && run.phase !== 'held') this.enter(run, next, now)
  }

  // after go-live: every board switches to the new ruleset and reads its first page; players come back once standings
  // are rechecked and D1 has all but REOPEN_OUTBOX changes
  private async settleAfter(run: Run, now: number): Promise<void> {
    const states = await this.cutover(run)
    const ready = states.every((state) => state && state.live === run.rulesetId && !state.standings)
    const outbox = states.reduce((sum, state) => sum + (state?.outbox ?? 0), 0)
    if (!ready || outbox >= REOPEN_OUTBOX) return
    run.phases.reopened = now
    if (run.noticeId) await this.notice(run, { action: 'end', message: NOTICE.done })
    await this.alert(ALERT.reopened(run, now))
    this.enter(run, 'cleanup', now)
  }

  // the boards remove the old ruleset's tables at the idle budget; the run ends when none is left
  private async cleanup(run: Run, now: number): Promise<void> {
    const states = await this.cutover(run)
    if (states.every((state) => state && !state.retiring)) this.enter(run, 'done', now)
  }

  private async cutover(run: Run) {
    const resonators = await rulesetResonators(this.env.DB, run.rulesetId)
    return Promise.all(resonators.map((resonator) => boardOf(this.env, resonator).cutover(Number(resonator)).catch((error: unknown) => {
      console.error('board cutover failed', resonator, error)
      return null
    })))
  }

  // one tick of the control law over the boards that reported, with the scorer's reports since the last tick
  private async steer(run: Run, now: number): Promise<void> {
    const controls = this.controls
    const inputs = new Map<number, BoardInput>()
    for (const resonator of new Set([...controls.keys(), ...this.reports.keys(), ...this.scorerSince.overloaded.keys(), ...this.scorerSince.failed.keys()])) {
      const report = this.reports.get(resonator) ?? null
      const done = report?.done ?? this.lastDone.get(resonator) ?? 0
      inputs.set(resonator, { control: controls.get(resonator) ?? firstControl(run.profile), report,
        doneDelta: Math.max(0, done - (this.lastDone.get(resonator) ?? done)), overloaded: this.scorerSince.overloaded.get(resonator) ?? 0,
        failed: this.scorerSince.failed.get(resonator) ?? 0 })
      if (report) this.lastDone.set(resonator, report.done)
      if (report?.d1Batches) run.d1PeakMs = Math.max(run.d1PeakMs, Math.round(report.d1Ms / report.d1Batches))
    }
    run.overloaded += [...this.scorerSince.overloaded.values()].reduce((sum, count) => sum + count, 0)
    const decision = decide(run.profile, inputs, this.scorerSince.errors, STALL_MS, now)
    this.controls = decision.controls
    this.reports.clear()
    this.scorerSince = { overloaded: new Map(), failed: new Map(), errors: 0 }
    if (decision.bottleneck !== run.bottleneck) {
      run.bottleneck = decision.bottleneck
      run.bottlenecks = [...run.bottlenecks, [now, decision.bottleneck] as [number, string]].slice(-BOTTLENECKS_KEPT)
    }
    const floored = [...decision.controls].filter(([, control]) => control.floorSince != null && now - control.floorSince >= FLOOR_ALERT_MS)
      .map(([resonator]) => resonator)
    const problems: Record<string, string> = {}
    if (floored.length && run.profile === 'window') problems.floor = ALERT.floor(floored, run)
    if (decision.bottleneck === 'scorer errors') problems.scorer = ALERT.scorerErrors(decision.errorRate)
    await alertProblems(this.env, 'rollout', problems, now)
  }

  // a window past its planned length alerts staff, then again every OVERRUN_REPEAT_MS
  private async overrun(run: Run, now: number): Promise<void> {
    if (run.profile !== 'window' || !IN_WINDOW.has(run.phase)) return
    const started = run.phases.starting ?? run.startsAt
    if (now < started + run.windowMs) return
    if (run.overrunAlertAt != null && now - run.overrunAlertAt < OVERRUN_REPEAT_MS) return
    run.overrunAlertAt = now
    await this.alert(ALERT.overrun(run, now))
  }

  private enter(run: Run, phase: Phase, now: number): void {
    run.phase = phase
    run.phases[phase] = now
    run.recordedAt = 0
  }

  private spreadMs(): number {
    const value = Number(this.env.GOVERNOR_SPREAD_MS)
    return this.env.GOVERNOR_SPREAD_MS != null && Number.isFinite(value) && value >= 0 ? value : SPREAD_MS
  }

  // the expected length of scoring every build of the live ruleset at the mean rate of the last runs
  private async estimate(): Promise<number | null> {
    const live = await liveRulesetId(this.env.DB)
    if (!live) return null
    const [runs, totals] = await Promise.all([finishedRuns(this.env.DB, 3), rulesetJobs(this.env, live, { force: false })])
    return estimateOf(totals.builds, runs.map((row) => row.mean_rate ?? 0))
  }

  // the notice

  // changes the service's state as staff would, with the run's progress on the notice it changed
  private async notice(run: Run, change: StatusChange) {
    if (!this.env.STATUS) return null
    const now = Date.now()
    const record = await freshServiceRecord(this.env)
    // a window starts only its own announcement and leaves other announcements by staff unchanged
    const upcoming = upcomingNotice(record, now)
    if (change.action === 'start' && upcoming && upcoming.id !== run.noticeId) {
      throw new HttpError('duplicate', `other work is announced for ${new Date(upcoming.startsAt).toISOString()}; end it or abort the rollout`)
    }
    // an update or end changes only the run's own notice, and skips a notice that staff already ended
    const own = record.notices.some((entry) => entry.id === run.noticeId && entry.resolvedAt == null)
    // the run's announcement, in effect once its time came, starts as the window's notice
    if (change.action === 'start' && own) {
      const notices = record.notices.map((entry) => entry.id === run.noticeId ? { ...entry, startsAt: now, mode: change.mode ?? entry.mode,
        message: change.message ?? entry.message, endsAt: change.endsAt ?? entry.endsAt, rollout: this.rolloutOf(run) } : entry)
      await storeServiceRecord(this.env, { ...record, notices }, now)
      return notices.find((entry) => entry.id === run.noticeId) ?? null
    }
    if ((change.action === 'update' || change.action === 'end') && !own) return null
    const next = changed(record, change, now)
    const notice = next.notice ? { ...next.notice, rollout: this.rolloutOf(run) } : null
    await storeServiceRecord(this.env, notice ? { ...next.record, notices: next.record.notices.map((entry) => entry.id === notice.id ? notice : entry) } : next.record, now)
    return notice
  }

  private rolloutOf(run: Run): NoticeRollout {
    return { id: run.rulesetId, done: run.progress.done, total: run.progress.total, etaAt: run.progress.etaAt }
  }

  // writes the run's progress onto its notice
  private async writeProgress(run: Run, now: number): Promise<void> {
    this.progressAt = now
    if (!this.env.STATUS || !run.noticeId) return
    const record = await freshServiceRecord(this.env)
    if (!record.notices.some((notice) => notice.id === run.noticeId && notice.resolvedAt == null)) return
    await storeServiceRecord(this.env, { ...record, notices: record.notices.map((notice) => notice.id === run.noticeId
      ? { ...notice, rollout: this.rolloutOf(run) } : notice) }, now)
  }

  private async alert(text: string): Promise<void> {
    await postWebhook(this.env.ALERT_WEBHOOK, text)
  }

  // the run's row in D1, on each phase change (recordedAt 0) or RECORD_MS after the last write
  private async record(run: Run, now: number, force: boolean): Promise<void> {
    if (!force && run.recordedAt && now - run.recordedAt < RECORD_MS) return
    const scoringAt = run.phases.scoring
    const flippedAt = run.phases.flipping ?? run.phases.after
    const scored = run.doneAtBegin == null ? 0 : Math.max(0, run.progress.done - run.doneAtBegin)
    const meanRate = scoringAt != null && flippedAt != null && flippedAt > scoringAt ? scored / ((flippedAt - scoringAt) / 1000) : null
    const outcome = run.phase === 'aborted' ? 'aborted' : run.phases.after != null ? 'live' : 'running'
    try {
      await putRunStatement(this.env.DB, {
        ruleset_id: run.rulesetId, profile: run.profile, outcome, phase: run.phase, scheduled_at: run.scheduledAt, starts_at: run.startsAt,
        window_ms: run.windowMs, estimate_ms: run.estimateMs, builds: scored, carried: run.began?.carried.length ?? 0,
        peak_rate: Math.round(run.peakRate * 100) / 100, mean_rate: meanRate == null ? null : Math.round(meanRate * 100) / 100,
        overloaded: run.overloaded, d1_peak_ms: run.d1PeakMs, phases: JSON.stringify(run.phases), bottlenecks: JSON.stringify(run.bottlenecks),
        started_by: run.startedBy, updated_at: now,
      }).run()
      run.recordedAt = now
    } catch (error) {
      console.error('rollout run not recorded', run.rulesetId, error)
    }
  }
}
