/*
  Author: Runor Ewhro
  description: hourly upkeep: deletes expired sessions, sign-ins, notifications, projections and refused images,
               requeues lost reads, adds missing address slugs, runs every board's upkeep, advances rollouts and
               rechecks discord role tiers. each part has a row limit per pass.
*/

import type { ApiEnv } from '../../env.ts'
import { STALL_MS } from '../../board/BoardDO.ts'
import { accountsWithoutSlug, pruneOAuthStatesStatement } from '../../db/accounts.ts'
import { pruneEndedHoldsStatement, pruneSessionsStatement } from '../../db/identity.ts'
import { purgeNotificationsStatement } from '../../db/notifications.ts'
import { pruneBoardSyncStatement, pruneUploadSlotsStatement, pruneUploadsStatement } from '../../db/projections.ts'
import { SLOT_MS } from '../activity/activity.ts'
import { eraseRefusedImages } from '../cards/retention.ts'
import { hourlyRoleSync, type SyncReport } from '../discord/roles.ts'
import { accountSlug } from '../people/people.ts'
import { requeueStuck, STUCK_PENDING_MS } from '../read/queue.ts'
import { advanceRollouts, type RolloutReport } from '../rulesets/rollouts.ts'
import { sweepBoards, type BoardSweep } from './boards.ts'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
// age past expiry at which a session row is deleted, stored until then for the audit trail of recent logins
const SESSION_GRACE_MS = DAY_MS
// the age at which uploads leave the activity strip and feeds and are deleted
const UPLOADS_KEEP_MS = 90 * DAY_MS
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
  scoring: BoardSweep
  rollouts: RolloutReport
  discordRoles: SyncReport
}

type MaintenanceEnv = Pick<ApiEnv, 'LB' | 'BOARDS' | 'CARD_REGISTRY' | 'CARDS' | 'READ_QUEUE' | 'REFUSED_IMAGE_KEEP_DAYS' | 'SESSION_KEY'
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

// `stallMs` shortens the windows for stalled jobs and lost reads in local dev, where each hot reload drops the queues
export async function maintain(env: MaintenanceEnv, now: number, options: { stallMs?: number } = {}): Promise<MaintenanceReport> {
  const db = env.LB
  const ended = now - SESSION_GRACE_MS
  // delete an ended session's uid claims first, then the session
  await pruned((limit) => pruneEndedHoldsStatement(db, ended, limit))
  const sessionsDeleted = await pruned((limit) => pruneSessionsStatement(db, ended, limit))
  await pruned((limit) => pruneOAuthStatesStatement(db, now, limit))
  // read notifications are deleted after 90 days, unread ones after a year
  await pruned((limit) => purgeNotificationsStatement(db, now - 90 * DAY_MS, now - 365 * DAY_MS, limit))
  await pruned((limit) => pruneUploadsStatement(db, now - UPLOADS_KEEP_MS, limit))
  await pruned((limit) => pruneUploadSlotsStatement(db, Math.floor((now - UPLOADS_KEEP_MS) / SLOT_MS), limit))
  await pruned((limit) => pruneBoardSyncStatement(db, now - BOARD_SYNC_KEEP_MS, limit))

  const imagesErased = await eraseRefusedImages(env, now)
  const requeued = await requeueStuck(env, now, Math.min(STUCK_PENDING_MS, options.stallMs ?? STUCK_PENDING_MS))

  // give accounts without an address slug one, a slice each run
  const bare = await accountsWithoutSlug(db, SLUG_BATCH)
  for (const account of bare) await accountSlug(db, account, now)

  const scoring = await sweepBoards(env, options.stallMs ?? STALL_MS)
  const rollouts = await advanceRollouts(env, now)
  // a failed discord pass leaves its rows due for the next one
  const discordRoles = await hourlyRoleSync(env, now).catch((error) => {
    console.error('discord role sync failed', error)
    return { checked: 0, pushed: 0, renewed: 0, dropped: 0, failed: 0, limited: false }
  })
  return { sessionsDeleted, slugsMade: bare.length, imagesErased, requeued, scoring, rollouts, discordRoles }
}
