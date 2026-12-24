/*
  Author: Runor Ewhro
  description: an account's follows (the app's pins), its follow feed, its bookmarks, and the leaderboard rows deleted
               with an account.
*/

import { maskedSql } from '../../platform/db/identity.ts'
import { refColumns, type RefColumns } from '../../platform/db/people.ts'

export type FollowKind = 'player' | 'board'

// follows

// the most players or boards an account can follow, counted per kind
export const FOLLOW_CAP = 500

export const followStatement = (db: D1Database, accountId: string, kind: FollowKind, target: string, now: number) =>
  db.prepare('INSERT OR IGNORE INTO follows (account_id, kind, target, created_at) VALUES (?, ?, ?, ?)').bind(accountId, kind, target, now)

export const unfollowStatement = (db: D1Database, accountId: string, kind: FollowKind, target: string) =>
  db.prepare('DELETE FROM follows WHERE account_id = ? AND kind = ? AND target = ?').bind(accountId, kind, target)

export async function followCount(db: D1Database, accountId: string, kind: FollowKind): Promise<number> {
  return (await db.prepare('SELECT COUNT(*) AS n FROM follows WHERE account_id = ? AND kind = ?').bind(accountId, kind).first<{ n: number }>())!.n
}

export const isFollowing = async (db: D1Database, accountId: string, kind: FollowKind, target: string): Promise<boolean> =>
  (await db.prepare('SELECT 1 AS n FROM follows WHERE account_id = ? AND kind = ? AND target = ?').bind(accountId, kind, target).first()) != null

// how many accounts follow any of a person's uids
export async function followerCount(db: D1Database, uids: string[]): Promise<number> {
  return (await db.prepare(`SELECT COUNT(DISTINCT account_id) AS n FROM follows WHERE kind = 'player' AND target IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(uids)).first<{ n: number }>())!.n
}

// whether an account follows (pins) any of a person's uids
export const followsAny = async (db: D1Database, accountId: string, uids: string[]): Promise<boolean> =>
  (await db.prepare(`SELECT 1 AS n FROM follows WHERE account_id = ? AND kind = 'player' AND target IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .bind(accountId, JSON.stringify(uids)).first()) != null

interface FollowedPlayerRow extends RefColumns {
  // the player's newest listed builds, up to three, as a json array of ids
  listed: string
}

// the listed players an account follows, oldest follow first; follows of unlisted or banned players stay stored
export async function followedPlayers(db: D1Database, accountId: string): Promise<FollowedPlayerRow[]> {
  const { results } = await db.prepare(`SELECT ${refColumns('f.target')},
      (SELECT json_group_array(active) FROM (SELECT active FROM player_boards WHERE uid = f.target AND active IS NOT NULL
        ORDER BY COALESCE(listed_at, updated_at) DESC LIMIT 3)) AS listed
    FROM follows f JOIN listed_players p ON p.uid = f.target
    WHERE f.account_id = ? AND f.kind = 'player' AND NOT ${maskedSql('p')} ORDER BY f.created_at, f.target`).bind(accountId).all<FollowedPlayerRow>()
  return results
}

export async function followedBoards(db: D1Database, accountId: string): Promise<string[]> {
  const { results } = await db.prepare(`SELECT target FROM follows WHERE account_id = ? AND kind = 'board' ORDER BY created_at, target`)
    .bind(accountId).all<{ target: string }>()
  return results.map((row) => row.target)
}

// an account's followed uploads after `since`: the latest `perTarget` of each followed board and player, including
// the player's other uids, each read from its own index (recent_uploads_board, recent_uploads_uid). filtering all
// uploads by follows reads the whole table when those targets posted little (12 s over 3.9M local uploads)
export const followedUploads = (account: string, since: string, perTarget: string) => `
  SELECT u.build_id, u.uid, u.resonator_id, u.at FROM follows f JOIN recent_uploads u ON u.build_id IN (
    SELECT r.build_id FROM recent_uploads r WHERE r.resonator_id = f.target AND r.shown = 1 AND r.at > ${since}
    ORDER BY r.at DESC LIMIT ${perTarget})
  WHERE f.account_id = ${account} AND f.kind = 'board'
  UNION
  SELECT u.build_id, u.uid, u.resonator_id, u.at FROM (
      SELECT f.target AS uid FROM follows f WHERE f.account_id = ${account} AND f.kind = 'player'
      UNION
      SELECT s.uid FROM follows f JOIN account_uids l ON l.uid = f.target JOIN account_uids s ON s.account_id = l.account_id
      WHERE f.account_id = ${account} AND f.kind = 'player') t
    JOIN players p ON p.uid = t.uid JOIN recent_uploads u ON u.build_id IN (
      SELECT r.build_id FROM recent_uploads r WHERE r.uid = t.uid AND r.shown = 1 AND r.at > ${since} ORDER BY r.at DESC LIMIT ${perTarget})
  WHERE NOT ${maskedSql('p')}`

// the highest count of new uploads a feed reports
const FRESH_CAP = 999

// uploads in an account's follow feed after a time, up to FRESH_CAP
export async function freshInFeed(db: D1Database, accountId: string, since: number): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM (${followedUploads('?1', '?2', String(FRESH_CAP))})`)
    .bind(accountId, since).first<{ n: number }>()
  return Math.min(row?.n ?? 0, FRESH_CAP)
}

export const setFeedSeenStatement = (db: D1Database, accountId: string, now: number) =>
  db.prepare('UPDATE accounts SET feed_seen_at = ? WHERE id = ?').bind(now, accountId)

// bookmarks: private saves of builds, deleted with the build

export const BOOKMARK_CAP = 500

export const bookmarkStatement = (db: D1Database, accountId: string, buildId: string, now: number) =>
  db.prepare('INSERT INTO bookmarks (account_id, build_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(accountId, buildId, now)

export const unbookmarkStatement = (db: D1Database, accountId: string, buildId: string) =>
  db.prepare('DELETE FROM bookmarks WHERE account_id = ? AND build_id = ?').bind(accountId, buildId)

export const bookmarkCount = async (db: D1Database, accountId: string): Promise<number> =>
  (await db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE account_id = ?').bind(accountId).first<{ n: number }>())?.n ?? 0

export const isBookmarked = async (db: D1Database, accountId: string, buildId: string): Promise<boolean> =>
  (await db.prepare('SELECT 1 AS n FROM bookmarks WHERE account_id = ? AND build_id = ?').bind(accountId, buildId).first()) != null

// an account's bookmarks, newest first; the boards resolve which can be opened (leaderboard/features/people/crossBoard.ts)
export async function bookmarksOf(db: D1Database, accountId: string): Promise<Array<{ build_id: string; created_at: number }>> {
  const { results } = await db.prepare('SELECT build_id, created_at FROM bookmarks WHERE account_id = ? ORDER BY created_at DESC')
    .bind(accountId).all<{ build_id: string; created_at: number }>()
  return results
}

// the statements that delete an account's leaderboard rows: follows, bookmarks, card presets, featured builds, card
// looks and saved views (the platform deletes its own, platform/db/people.ts)
export const deleteAccountRowsStatements = (db: D1Database, accountId: string) => [
  db.prepare('DELETE FROM follows WHERE account_id = ?').bind(accountId),
  db.prepare('DELETE FROM bookmarks WHERE account_id = ?').bind(accountId),
  db.prepare('DELETE FROM card_presets WHERE account_id = ?').bind(accountId),
  db.prepare(`DELETE FROM documents WHERE (kind IN ('featured', 'views') AND owner_id = ?1) OR (kind = 'card' AND owner_id LIKE ?1 || ':%')`)
    .bind(accountId),
]
