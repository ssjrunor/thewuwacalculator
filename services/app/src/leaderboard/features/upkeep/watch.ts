/*
  Author: Runor Ewhro
  description: watches for problems and posts each to the staff channel once when it starts and once when it clears. the
               five-minute cron checks storage, cards and the hourly run, the hourly cron checks boards and backups, and
               the rollout governor reports a rollout's saturation and scorer errors (group 'rollout').
*/

import type { ApiEnv } from '../../../env.ts'
import { postWebhook } from '../../../platform/clients/alerts.ts'
import { storageUp } from '../../../platform/shared/retry.ts'
import { ALL_SHARDS, shardStub } from '../../shared/stubs.ts'
import { lastUpkeep } from '../../../platform/shared/status.ts'
import { STUCK_PENDING_MS } from '../read/queue.ts'
import { UPKEEP_LATE_MS } from '../../../platform/features/service/ready.ts'
import { latestObjects } from './backups.ts'
import type { MaintenanceReport } from './maintain.ts'
import { HOUR_MS } from '../../../platform/shared/time.ts'

// the nightly backup is late after this long
const BACKUP_LATE_MS = 26 * HOUR_MS
// changes left on the boards after a pass that sends each board's next batch; fewer are ordinary traffic
const OUTBOX_LATE = 1_000
// recent audit rows searched for dead letters, because audit_log has no index on its time
const AUDIT_ROWS = 2_000
// refused reads in an hour that count as a problem; one broken card does not
const FAILED_READS = 3
// a stuck card is requeued by the hourly upkeep, so it is a problem only past the next run
const STUCK_MS = STUCK_PENDING_MS + HOUR_MS + 10 * 60_000

type WatchEnv = Pick<ApiEnv, 'DB' | 'CARDS' | 'CARD_REGISTRY' | 'STATUS' | 'BACKUPS' | 'ALERT_WEBHOOK'>

// a problem by its key; its text can change while it lasts
type Problems = Record<string, string>
type Open = Record<string, { since: number; text: string }>

const minutes = (ms: number) => ms < 2 * HOUR_MS ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / HOUR_MS)} h`

// posts the problems that started and cleared since the group's last run. the state is stored after discord accepts
// the post, so the next run sends a failed post again
export async function report(env: Pick<WatchEnv, 'STATUS' | 'ALERT_WEBHOOK'>, group: 'often' | 'hourly' | 'rollout', problems: Problems, now: number): Promise<{ opened: string[]; cleared: string[] }> {
  for (const [key, text] of Object.entries(problems)) console.error('problem', key, text)
  if (!env.STATUS || !env.ALERT_WEBHOOK) return { opened: [], cleared: [] }
  const stateKey = `watch:${group}`
  const open = await env.STATUS.get<Open>(stateKey, { type: 'json' }) ?? {}
  const opened = Object.keys(problems).filter((key) => !open[key])
  const cleared = Object.keys(open).filter((key) => !problems[key])
  if (!opened.length && !cleared.length) return { opened, cleared }
  const lines = [...opened.map((key) => `**problem:** ${problems[key]}`),
    ...cleared.map((key) => `**cleared after ${minutes(now - open[key].since)}:** ${open[key].text}`)]
  if (!await postWebhook(env.ALERT_WEBHOOK, lines.join('\n'))) return { opened: [], cleared: [] }
  const next: Open = Object.fromEntries(Object.entries(problems).map(([key, text]) => [key, open[key] ?? { since: now, text }]))
  await env.STATUS.put(stateKey, JSON.stringify(next))
  return { opened, cleared }
}

// the five-minute checks
export async function watchOften(env: WatchEnv, now: number): Promise<Problems> {
  const problems: Problems = {}
  // a second try, so one lost connection is not reported
  const up = await storageUp(env.DB, env.CARDS) || await storageUp(env.DB, env.CARDS)
  if (!up) problems.storage = 'D1 or the card bucket is not responding'
  const run = await lastUpkeep(env).catch(() => null)
  if (run && now - run.at > UPKEEP_LATE_MS) problems.upkeep = `the hourly upkeep last finished ${minutes(now - run.at)} ago`
  try {
    const shards = await Promise.all(ALL_SHARDS.map(async (shard) => {
      const stub = shardStub(env, shard)
      const [stuck, refused] = await Promise.all([stub.stuckPending(shard, now - STUCK_MS, 50), stub.refusals(shard, now - HOUR_MS, ['read_failed'], 1)])
      return { stuck: stuck.length, failed: Object.values(refused.counts).reduce((sum, n) => sum + n, 0) }
    }))
    const stuck = shards.reduce((sum, shard) => sum + shard.stuck, 0)
    const failed = shards.reduce((sum, shard) => sum + shard.failed, 0)
    if (stuck) problems.stuck = `${stuck} card${stuck === 1 ? ' has' : 's have'} waited over ${minutes(STUCK_MS)} to be read`
    if (failed >= FAILED_READS) problems.reads = `${failed} cards failed to read in the last hour`
  } catch (error) {
    console.error('card registry not watched', error)
    problems.registry = 'the card registry is not responding'
  }
  if (up) {
    const dead = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (SELECT at, action FROM audit_log ORDER BY rowid DESC LIMIT ${AUDIT_ROWS})
      WHERE at >= ? AND action = 'score.dead_letter'`).bind(now - HOUR_MS).first<number>('n').catch(() => 0)
    if (dead) problems.scores = `${dead} score${dead === 1 ? '' : 's'} failed every attempt in the last hour`
  }
  return problems
}

// the hourly checks, from the upkeep's own report and the backups
export async function watchHourly(env: WatchEnv, report: MaintenanceReport, now: number): Promise<Problems> {
  const problems: Problems = {}
  if (report.failed.length) problems.steps = `upkeep failed at: ${report.failed.join(', ')}`
  if (report.scoring?.abandoned) problems.jobs = `${report.scoring.abandoned} scoring job${report.scoring.abandoned === 1 ? '' : 's'} gave up on missing cells`
  if (report.scoring?.unreachable) problems.boards = `${report.scoring.unreachable} board${report.scoring.unreachable === 1 ? '' : 's'} did not respond`
  if ((report.scoring?.outbox ?? 0) > OUTBOX_LATE) problems.outbox = `boards have ${report.scoring!.outbox} changes D1 has not taken`
  if (env.BACKUPS) {
    const age = await backupAge(env.BACKUPS, now).catch(() => undefined)
    if (age === null) problems.backup = 'there is no database backup'
    else if (age !== undefined && age > BACKUP_LATE_MS) problems.backup = `the last database backup is ${minutes(age)} old`
    // before the first nightly copy there is no manifest to check
    const objects = await latestObjects(env.BACKUPS).catch(() => null)
    if (objects && now - objects.at > BACKUP_LATE_MS) problems.objects = `the last copy of the boards is ${minutes(now - objects.at)} old`
    else if (objects?.failed.length) problems.objects = `the last copy of the boards missed ${objects.failed.length}: ${objects.failed.slice(0, 5).join(', ')}`
  }
  return problems
}

// the newest database copy's age, or null without one. names start with their utc time (tools/backup.mjs), so the last
// in name order is the newest
async function backupAge(bucket: R2Bucket, now: number): Promise<number | null> {
  let newest: number | null = null
  let cursor: string | undefined
  do {
    const page = await bucket.list({ prefix: 'd1/', ...(cursor ? { cursor } : {}) })
    for (const object of page.objects) newest = Math.max(newest ?? 0, object.uploaded.getTime())
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  return newest === null ? null : now - newest
}
