/*
  Author: Runor Ewhro
  description: D1's per-board projections, written from board outboxes as one ordered D1 batch each.
*/

// a batch starts with a board_sync row, so a resent one fails without changes, and the board reads D1's last seq from
//   it. every op except a notice is a state write
// a batch with standings marks the discord role rows of those players' accounts due (platform/features/discord/roles.ts)

import { formatBuildId, fromGbid, uidToText } from '../../platform/shared/ids.ts'
import { fromQ } from '../shared/score.ts'
import type { OutboxOp } from '../shared/board.ts'
import { dueOfUidsStatement } from '../../platform/db/discordRoles.ts'
import { repairPlayerStatement } from '../../platform/db/identity.ts'

const publicId = (gbid: number) => formatBuildId(fromGbid(gbid))

function statementsOf(db: D1Database, resonator: string, op: OutboxOp, now: number): D1PreparedStatement[] {
  switch (op.op) {
    case 'player_board':
      // the row exists while any build is stored, because it lists the player's boards
      return [(op.kept ?? op.standing) > 0
        ? db.prepare(`INSERT INTO player_boards (uid, resonator_id, standing, active, listed, listed_at, sequence, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (uid, resonator_id) DO UPDATE SET standing = excluded.standing,
            active = excluded.active, listed = excluded.listed, listed_at = excluded.listed_at, sequence = excluded.sequence,
            updated_at = excluded.updated_at`)
          .bind(uidToText(op.uid), resonator, op.standing, op.active == null ? null : publicId(op.active),
            op.listed == null ? null : publicId(op.listed), op.listedAt, op.seq, now)
        : db.prepare('DELETE FROM player_boards WHERE uid = ? AND resonator_id = ?').bind(uidToText(op.uid), resonator)]
    case 'player':
      return [repairPlayerStatement(db, { ...op, uid: uidToText(op.uid) })]
    case 'upload':
      return [db.prepare(`INSERT INTO recent_uploads (build_id, uid, resonator_id, at, shown) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (build_id) DO UPDATE SET at = excluded.at, shown = excluded.shown`)
        .bind(publicId(op.gbid), uidToText(op.uid), resonator, op.at, op.shown ? 1 : 0)]
    case 'upload_changed':
      // an update only, so a pruned row stays deleted; its trigger increments uploads_changes
      return [db.prepare('UPDATE recent_uploads SET at = at WHERE build_id = ?').bind(publicId(op.gbid))]
    case 'unverified':
      return [op.waiting
        ? db.prepare('INSERT INTO unverified_builds (build_id, uid, at) VALUES (?, ?, ?) ON CONFLICT (build_id) DO NOTHING')
          .bind(publicId(op.gbid), uidToText(op.uid), op.at)
        : db.prepare('DELETE FROM unverified_builds WHERE build_id = ?').bind(publicId(op.gbid))]
    case 'board':
      return [db.prepare(`INSERT INTO boards (resonator_id, ruleset_id, total, top, top_score, head, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (resonator_id) DO UPDATE SET ruleset_id = excluded.ruleset_id, total = excluded.total, top = excluded.top,
          top_score = excluded.top_score, head = excluded.head, updated_at = excluded.updated_at`)
        .bind(resonator, op.rulesetId, op.total, JSON.stringify(op.top.map(publicId)), op.topQ == null ? null : fromQ(op.topQ),
          op.head ? JSON.stringify(op.head) : null, op.at)]
    case 'notify': {
      // notifications go to the account the uid is linked to; a uid on no account gets none
      const build = publicId(op.build)
      return [db.prepare(`INSERT INTO notifications (id, account_id, kind, subject_id, build_id, actor_uid, count, data, created_at, read_at)
          SELECT ?1, l.account_id, ?2, ?3, ?4, ?5, 1, ?6, ?7, NULL FROM account_uids l WHERE l.uid = ?8
          ON CONFLICT (account_id, kind, subject_id) WHERE read_at IS NULL
          DO UPDATE SET count = count + 1, created_at = excluded.created_at, actor_uid = excluded.actor_uid, data = excluded.data`)
        .bind(crypto.randomUUID(), op.kind, publicId(op.subject), build, op.actorUid == null ? null : uidToText(op.actorUid),
          JSON.stringify(op.data), op.at, uidToText(op.uid))]
    }
    case 'build_gone': {
      // rows attached to a deleted build: its uploads row, review row, bookmarks and notifications
      const id = publicId(op.gbid)
      return [
        db.prepare('DELETE FROM recent_uploads WHERE build_id = ?').bind(id),
        db.prepare('DELETE FROM unverified_builds WHERE build_id = ?').bind(id),
        db.prepare('DELETE FROM bookmarks WHERE build_id = ?').bind(id),
        db.prepare('DELETE FROM notifications WHERE build_id = ?').bind(id),
      ]
    }
  }
}

// apply one board's ops oldest first and return D1's last seq: this batch's, or the one recorded by an earlier
// delivery of it
export async function applyOutbox(db: D1Database, resonator: string, ops: Array<{ seq: number; op: OutboxOp }>, now: number): Promise<number> {
  if (!ops.length) return 0
  const first = ops[0].seq
  const last = ops[ops.length - 1].seq
  // the players whose standing changed, since a listed or removed build can change an account's best score
  const moved = [...new Set(ops.flatMap((entry) => entry.op.op === 'player_board' ? [uidToText(entry.op.uid)] : []))]
  try {
    await db.batch([
      db.prepare('INSERT INTO board_sync (resonator_id, first_seq, last_seq, at) VALUES (?, ?, ?, ?)').bind(resonator, first, last, now),
      ...ops.flatMap((entry) => statementsOf(db, resonator, entry.op, now)),
      ...moved.length ? [dueOfUidsStatement(db, moved)] : [],
    ])
    return last
  } catch (error) {
    const done = await db.prepare('SELECT last_seq FROM board_sync WHERE resonator_id = ? AND first_seq = ?').bind(resonator, first)
      .first<{ last_seq: number }>()
    if (done) return done.last_seq
    throw error
  }
}

// board_sync rows are needed only until their board has deleted the applied ops
export const pruneBoardSyncStatement = (db: D1Database, before: number, limit: number) => db.prepare(`DELETE FROM board_sync
  WHERE (resonator_id, first_seq) IN (SELECT resonator_id, first_seq FROM board_sync WHERE at < ? LIMIT ?)`).bind(before, limit)

// a board's D1 rows, deleted before a restored board sends its own (Standings.resend), which removes the rows of
// builds the board lacks. its applied batches are deleted too, because the restored board numbers its outbox from an
// earlier seq
export const clearBoardStatements = (db: D1Database, resonator: string) => [
  db.prepare('DELETE FROM board_sync WHERE resonator_id = ?').bind(resonator),
  db.prepare('DELETE FROM player_boards WHERE resonator_id = ?').bind(resonator),
  db.prepare('DELETE FROM recent_uploads WHERE resonator_id = ?').bind(resonator),
  db.prepare(`DELETE FROM unverified_builds WHERE build_id LIKE ? || '-%'`).bind(resonator),
]

// uploads older than `before`, at most `limit`
export const pruneUploadsStatement = (db: D1Database, before: number, limit: number) => db.prepare(`DELETE FROM recent_uploads
  WHERE build_id IN (SELECT build_id FROM recent_uploads WHERE at < ? LIMIT ?)`).bind(before, limit)

// upload slots before slot `beforeSlot`, at most `limit`
export const pruneUploadSlotsStatement = (db: D1Database, beforeSlot: number, limit: number) => db.prepare(`DELETE FROM upload_slots
  WHERE q IN (SELECT q FROM upload_slots WHERE q < ? LIMIT ?)`).bind(beforeSlot, limit)
