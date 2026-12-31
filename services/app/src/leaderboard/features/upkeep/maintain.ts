/*
  Author: Runor Ewhro
  description: hourly upkeep: deletes expired sessions, sign-ins, notifications, projections and refused images,
               requeues lost reads, reads reported cards again after a reader update, adds missing address slugs, runs
               every board's upkeep, advances rollouts and rechecks discord role tiers. each part has a row limit per
               pass.
*/

import type { ApiEnv } from '../../../env.ts'
import { STALL_MS } from '../../board/alarm.ts'
import { accountsWithoutSlug, pruneOAuthStatesStatement } from '../../../platform/db/accounts.ts'
import { pruneEndedHoldsStatement, pruneSessionsStatement } from '../../../platform/db/identity.ts'
import { purgeNotificationsStatement } from '../../../platform/db/notifications.ts'
import { pruneBoardSyncStatement, pruneUploadSlotsStatement, pruneUploadsStatement } from '../../db/projections.ts'
import { SLOT_MS } from '../activity/activity.ts'
import { eraseRefusedImages } from '../submissions/retention.ts'
import { hourlyRoleSync, type SyncReport } from '../../../platform/features/discord/roles.ts'
import { accountSlug } from '../../../platform/features/account/people.ts'
import { requeueStuck, STUCK_PENDING_MS } from '../read/queue.ts'
import { rereadReportedCards } from '../read/rereads.ts'
import { advanceRollouts, type RolloutReport } from '../rulesets/rollouts.ts'
import { UPLOADS_KEPT_MS } from '../../shared/board.ts'
import { sweepBoards, type BoardSweep } from './boards.ts'
import { DAY_MS } from '../../../platform/shared/time.ts'

// age past expiry at which a session row is deleted, stored until then for the audit trail of recent logins
const SESSION_GRACE_MS = DAY_MS
// how long applied outbox batches are remembered, well past any retry of one
const BOARD_SYNC_KEEP_MS = 7 * DAY_MS
// rows per indexed prune statement, which bounds each statement's time
const PRUNE_ROWS = 2_000
// maximum prune statements per table in a pass; the next hourly pass prunes the rest
const PRUNE_ROUNDS = 25
// accounts given an address slug per run, each a few reads and one write
const SLUG_BATCH = 100

export interface MaintenanceReport {
  sessionsDeleted: number
  // accounts given an address slug in this run (seeded accounts, and accounts without one)
  slugsMade: number
  imagesErased: number
  requeued: number
  // cards of open automatic reports sent to be read again by a newer reader
  reportRereads: number
  // null when the step failed
  scoring: BoardSweep | null
  rollouts: RolloutReport | null
  discordRoles: SyncReport | null
  // the steps that failed in this run
  failed: string[]
}

type MaintenanceEnv = Pick<ApiEnv, 'DB' | 'BOARDS' | 'CARD_REGISTRY' | 'CARDS' | 'READ_QUEUE' | 'REFUSED_IMAGE_KEEP_DAYS' | 'SESSION_KEY'
  | 'DISCORD_CLIENT_ID' | 'DISCORD_CLIENT_SECRET' | 'DISCORD_BOT_TOKEN'>

// repeat a bounded delete (at most `limit` rows) until it deletes fewer or PRUNE_ROUNDS is reached; returns the rows
// deleted
async function pruned(statement: (limit: number) => D1PreparedStatement, limit = PRUNE_ROWS): Promise<number> {
  let total = 0
  for (let round = 0; round < PRUNE_ROUNDS; round += 1) {
    const changes = (await statement(limit).run()).meta.changes ?? 0
    total += changes
    if (changes < limit) break
  }
  return total
}

// `stallMs` shortens the windows for stalled jobs and lost reads in local dev, where each hot reload drops the queues.
// each step runs whether or not an earlier one failed, and the report names the failed ones
export async function maintain(env: MaintenanceEnv, now: number, options: { stallMs?: number } = {}): Promise<MaintenanceReport> {
  const db = env.DB
  const ended = now - SESSION_GRACE_MS
  const failed: string[] = []
  const step = async <T>(name: string, fallback: T, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      console.error('maintenance step failed', name, error)
      failed.push(name)
      return fallback
    }
  }

  // delete an ended session's uid claims first, then the session
  const sessionsDeleted = await step('sessions', 0, async () => {
    await pruned((limit) => pruneEndedHoldsStatement(db, ended, limit))
    return pruned((limit) => pruneSessionsStatement(db, ended, limit))
  })
  await step('sign-ins', 0, () => pruned((limit) => pruneOAuthStatesStatement(db, now, limit)))
  // read notifications are deleted after 90 days, unread ones after a year
  await step('notifications', 0, () => pruned((limit) => purgeNotificationsStatement(db, now - 90 * DAY_MS, now - 365 * DAY_MS, limit)))
  await step('uploads', 0, () => pruned((limit) => pruneUploadsStatement(db, now - UPLOADS_KEPT_MS, limit)))
  await step('upload slots', 0, () => pruned((limit) => pruneUploadSlotsStatement(db, Math.floor((now - UPLOADS_KEPT_MS) / SLOT_MS), limit)))
  await step('board sync', 0, () => pruned((limit) => pruneBoardSyncStatement(db, now - BOARD_SYNC_KEEP_MS, limit)))

  const imagesErased = await step('refused images', 0, () => eraseRefusedImages(env, now))
  const requeued = await step('lost reads', 0, () => requeueStuck(env, now, Math.min(STUCK_PENDING_MS, options.stallMs ?? STUCK_PENDING_MS)))
  // once a newer card reader is live, the cards of open automatic reports are read again with it
  const reportRereads = await step('report rereads', 0, () => rereadReportedCards(env, now))

  // give accounts without an address slug one, a slice each run
  const slugsMade = await step('address slugs', 0, async () => {
    const bare = await accountsWithoutSlug(db, SLUG_BATCH)
    for (const account of bare) await accountSlug(db, account, now)
    return bare.length
  })

  const scoring = await step('boards', null, () => sweepBoards(env, options.stallMs ?? STALL_MS))
  const rollouts = await step('rollouts', null, () => advanceRollouts(env, now))
  // a failed discord pass leaves its rows due for the next one
  const discordRoles = await step('discord roles', null, () => hourlyRoleSync(env, now))
  return { sessionsDeleted, slugsMade, imagesErased, requeued, reportRereads, scoring, rollouts, discordRoles, failed }
}
