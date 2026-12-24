/*
  Author: Runor Ewhro
  description: player, uid claim and session records. a session acts for its account's linked uids or, signed out, for
               the uids it claimed with fresh cards.
*/

import { uuidv7 } from '../shared/ids.ts'
import { blocking } from './sanctions.ts'

export interface PlayerRow {
  uid: string
  region: string | null
  last_name: string | null
  // the first-drawn date of the card the name was read off; null for an undated name
  name_at: number | null
  hide_uid: 0 | 1
  // the player shows as Anonymous: no name, uid or profile, only their region
  anonymous: 0 | 1
  first_seen_at: number
  last_seen_at: number
  // incremented with every change the boards read (BoardDO.syncPlayer)
  ver: number
}

// increment ver for a board-relevant change stored outside the players row (a ban issued or lifted)
export const bumpPlayerStatement = (db: D1Database, uid: string) => db.prepare('UPDATE players SET ver = ver + 1 WHERE uid = ?').bind(uid)

interface SessionRow {
  token_hash: string
  // the signed-in account; null for a claim session, which acts only for its claimed uids
  account_id: string | null
  claim_id: string | null
  created_at: number
  expires_at: number
  revoked_at: number | null
}

// a uid's server digit, its first; the app maps digits to server names
function regionOf(uid: string): string | null {
  return /^\d{9}$/.test(uid) ? uid[0] : null
}

// the sql condition for showing a player without a name or profile (the player's choice); `p` is the players row
// alias, selected as `masked` by every query naming players
export const maskedSql = (p: string) => `(${p}.anonymous = 1)`
export const isMasked = (player: Pick<PlayerRow, 'anonymous'>): boolean => player.anonymous === 1

export const getPlayer = (db: D1Database, uid: string) =>
  db.prepare('SELECT * FROM players WHERE uid = ?').bind(uid).first<PlayerRow>()

// a player visible to lookups (listed_players: not banned)
export const getListedPlayer = (db: D1Database, uid: string) =>
  db.prepare('SELECT * FROM listed_players WHERE uid = ?').bind(uid).first<PlayerRow>()

// a players row for a uid read from an uploaded image, without its name until a build is verified
export const addPlayerStatement = (db: D1Database, uid: string, now: number) =>
  db.prepare(`INSERT INTO players (uid, region, last_name, name_at, hide_uid, first_seen_at, last_seen_at)
    VALUES (?, ?, NULL, NULL, 0, ?, ?) ON CONFLICT (uid) DO NOTHING`).bind(uid, regionOf(uid), now, now)

// repeat reads update the display name and last-seen time and leave privacy settings unchanged. an incoming name
// (`excluded`) replaces the stored one when it was read and its card was drawn at or after the stored name's, or the
// stored name is undated
const NEWER_NAME = `(excluded.last_name IS NOT NULL AND (players.name_at IS NULL OR excluded.name_at >= players.name_at))`

// staff set a player's name from their card; the name uses that card's date, or the stored date when that is newer
export function renamePlayerStatement(db: D1Database, uid: string, name: string, drawnAt: number) {
  return db.prepare(`UPDATE players SET last_name = ?1, name_at = MAX(COALESCE(name_at, 0), ?2), ver = ver + (last_name IS NOT ?1)
    WHERE uid = ?3`).bind(name, drawnAt, uid)
}

// records a uid read from a card; `nameAt` is the card's first-drawn date, and an older card does not rename the
// player
export function upsertPlayerStatement(db: D1Database, player: { uid: string; name: string | null; nameAt: number }, now: number) {
  return db.prepare(`INSERT INTO players (uid, region, last_name, name_at, hide_uid, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET
      last_name = CASE WHEN ${NEWER_NAME} THEN excluded.last_name ELSE players.last_name END,
      name_at = CASE WHEN ${NEWER_NAME} THEN excluded.name_at ELSE players.name_at END,
      last_seen_at = excluded.last_seen_at,
      ver = players.ver + (${NEWER_NAME} AND excluded.last_name IS NOT players.last_name)`)
    .bind(player.uid, regionOf(player.uid), player.name, player.name == null ? null : player.nameAt, now, now)
}

// stores a board's copy of a player that D1 lacks or has an older version of, after D1 was restored to an earlier time
export const repairPlayerStatement = (db: D1Database, player: { uid: string; name: string | null; hideUid: boolean; masked: boolean; ver: number; at: number }) =>
  db.prepare(`INSERT INTO players (uid, region, last_name, name_at, hide_uid, anonymous, first_seen_at, last_seen_at, ver)
    VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?6, ?7)
    ON CONFLICT (uid) DO UPDATE SET last_name = COALESCE(excluded.last_name, players.last_name), hide_uid = excluded.hide_uid,
      anonymous = excluded.anonymous, ver = excluded.ver WHERE excluded.ver > players.ver`)
    .bind(player.uid, regionOf(player.uid), player.name, player.hideUid ? 1 : 0, player.masked ? 1 : 0, player.at, player.ver)

export const setHideUidStatement = (db: D1Database, uid: string, hide: boolean) =>
  db.prepare('UPDATE players SET hide_uid = ?, ver = ver + 1 WHERE uid = ?').bind(hide ? 1 : 0, uid)

export const setAnonymousStatement = (db: D1Database, uid: string, anonymous: boolean) =>
  db.prepare('UPDATE players SET anonymous = ?, ver = ver + 1 WHERE uid = ?').bind(anonymous ? 1 : 0, uid)

export function insertClaimStatement(db: D1Database, claim: { uid: string; cardId: string }, now: number) {
  const id = uuidv7(now)
  return { id, statement: db.prepare(`INSERT INTO claims (id, uid, card_id, kind, created_at) VALUES (?, ?, ?, 'fresh_card', ?)`)
    .bind(id, claim.uid, claim.cardId, now) }
}

// only unrevoked sessions expiring strictly after the request time authenticate; `stopped` is 1 when a sanction
// blocks the session's account, which leaves the session without uids
export const findLiveSession = (db: D1Database, tokenHash: string, now: number) =>
  db.prepare(`SELECT s.*,
      EXISTS (SELECT 1 FROM sanctions x WHERE x.subject_kind = 'account' AND x.subject_id = s.account_id AND ${blocking('x', '?2')}) AS stopped
    FROM sessions s WHERE s.token_hash = ?1 AND s.revoked_at IS NULL AND s.expires_at > ?2`)
    .bind(tokenHash, now).first<SessionRow & { stopped: 0 | 1 }>()

export interface ActingRow {
  token_hash: string
  account_id: string | null
  expires_at: number
  acted_by: string
  staff_token: string
  uid: string | null
}

// a live acting session (platform/auth/acting.ts): valid with the live session of the curator who started it (`staffToken`,
// the token hash of the request's twc_session) while that curator has a role in `actingRoles`
export const findActingSession = (db: D1Database, tokenHash: string, staffToken: string, actingRoles: readonly string[], now: number) =>
  db.prepare(`SELECT s.token_hash, s.account_id, s.expires_at, a.acted_by, a.staff_token, a.uid
    FROM sessions s JOIN acting_sessions a ON a.token_hash = s.token_hash
    WHERE s.token_hash = ?1 AND s.revoked_at IS NULL AND s.expires_at > ?2 AND a.staff_token = ?3
      AND EXISTS (SELECT 1 FROM sessions c WHERE c.token_hash = a.staff_token AND c.account_id = a.acted_by
        AND c.revoked_at IS NULL AND c.expires_at > ?2)
      AND EXISTS (SELECT 1 FROM account_roles r WHERE r.account_id = a.acted_by AND r.role IN (SELECT value FROM json_each(?4)))`)
    .bind(tokenHash, now, staffToken, JSON.stringify(actingRoles)).first<ActingRow>()

// the sessions and acting_sessions rows of an acting session; the sessions row names the account acted as, or none
// for a uid with no account
export const insertActingStatements = (db: D1Database, acting: { tokenHash: string; accountId: string | null; uid: string | null;
  actedBy: string; staffToken: string; now: number; expiresAt: number }) => [
  db.prepare(`INSERT INTO sessions (token_hash, account_id, claim_id, created_at, expires_at, revoked_at) VALUES (?, ?, NULL, ?, ?, NULL)`)
    .bind(acting.tokenHash, acting.accountId, acting.now, acting.expiresAt),
  db.prepare(`INSERT INTO acting_sessions (token_hash, acted_by, staff_token, uid) VALUES (?, ?, ?, ?)`)
    .bind(acting.tokenHash, acting.actedBy, acting.staffToken, acting.uid),
]

// the acting session for a token, live or ended
export const actingRowOf = (db: D1Database, tokenHash: string) =>
  db.prepare(`SELECT s.token_hash, s.account_id, s.expires_at, a.acted_by, a.staff_token, a.uid
    FROM sessions s JOIN acting_sessions a ON a.token_hash = s.token_hash WHERE s.token_hash = ? AND s.revoked_at IS NULL`)
    .bind(tokenHash).first<ActingRow>()

interface SessionUidRow {
  uid: string
  // 1 when the uid is linked to the session's account, 0 when only this claim session has it
  linked: 0 | 1
  last_name: string | null
  hide_uid: 0 | 1
  anonymous: 0 | 1
}

// every uid a session acts for, oldest first: its account's linked uids, its claimed uids, or a curator's target uid,
// without uids blocked by a sanction
export async function sessionUids(db: D1Database, session: { tokenHash: string; accountId: string | null }, now = Date.now()): Promise<SessionUidRow[]> {
  const { results } = await db.prepare(`SELECT m.uid, m.linked, p.last_name, p.hide_uid, p.anonymous FROM (
      SELECT l.uid, 1 AS linked, l.linked_at AS at FROM account_uids l WHERE l.account_id = ?2
      UNION ALL
      SELECT h.uid, 0, h.created_at FROM uid_holds h WHERE h.token_hash = ?1 AND ?2 IS NULL
      UNION ALL
      SELECT a.uid, 0, 0 FROM acting_sessions a WHERE a.token_hash = ?1 AND a.uid IS NOT NULL) m
    JOIN players p ON p.uid = m.uid
    WHERE NOT EXISTS (SELECT 1 FROM sanctions x WHERE x.subject_kind = 'uid' AND x.subject_id = m.uid AND ${blocking('x', '?3')})
    ORDER BY m.at, m.uid`).bind(session.tokenHash, session.accountId, now).all<SessionUidRow>()
  return results
}

// whether a session can act for a uid
export const sessionHasUid = async (db: D1Database, session: { tokenHash: string; accountId: string | null }, uid: string, now = Date.now()) =>
  (await sessionUids(db, session, now)).some((row) => row.uid === uid)

export const revokeSessionStatement = (db: D1Database, tokenHash: string, now: number) =>
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').bind(now, tokenHash)

// uid_holds: the claim session that claimed each uid with a fresh card, one per uid, valid while its session is live

export interface HoldRow {
  uid: string
  token_hash: string
  claim_id: string
  created_at: number
}

// the live claim session of a uid, or null
export const liveHolder = (db: D1Database, uid: string, now: number) =>
  db.prepare(`SELECT h.* FROM uid_holds h JOIN sessions s ON s.token_hash = h.token_hash
    WHERE h.uid = ? AND s.revoked_at IS NULL AND s.expires_at > ?`).bind(uid, now).first<HoldRow>()

// a claim session's uids with the claim that proved each, oldest first
export async function holdsOf(db: D1Database, tokenHash: string): Promise<HoldRow[]> {
  const { results } = await db.prepare('SELECT * FROM uid_holds WHERE token_hash = ? ORDER BY created_at').bind(tokenHash).all<HoldRow>()
  return results
}

// assigns a uid to a claim session, replacing an ended session's claim
export const upsertHoldStatement = (db: D1Database, hold: { uid: string; tokenHash: string; claimId: string; now: number }) =>
  db.prepare(`INSERT INTO uid_holds (uid, token_hash, claim_id, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET token_hash = excluded.token_hash, claim_id = excluded.claim_id, created_at = excluded.created_at`)
    .bind(hold.uid, hold.tokenHash, hold.claimId, hold.now)

export const deleteHoldStatement = (db: D1Database, uid: string) =>
  db.prepare('DELETE FROM uid_holds WHERE uid = ?').bind(uid)

export const deleteSessionHoldsStatement = (db: D1Database, tokenHash: string) =>
  db.prepare('DELETE FROM uid_holds WHERE token_hash = ?').bind(tokenHash)

export const extendSessionStatement = (db: D1Database, tokenHash: string, expiresAt: number) =>
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ? AND revoked_at IS NULL').bind(expiresAt, tokenHash)

// create a claim session from the fresh card that proved its first uid
export const insertClaimSessionStatement = (db: D1Database, session: { tokenHash: string; claimId: string; now: number; expiresAt: number }) =>
  db.prepare(`INSERT INTO sessions (token_hash, account_id, claim_id, created_at, expires_at, revoked_at) VALUES (?, NULL, ?, ?, ?, NULL)`)
    .bind(session.tokenHash, session.claimId, session.now, session.expiresAt)

// claims of ended sessions, at most `limit`; the table has one row per claimed uid, so it is read whole
export const pruneEndedHoldsStatement = (db: D1Database, endedBefore: number, limit: number) => db.prepare(`DELETE FROM uid_holds
  WHERE uid IN (SELECT h.uid FROM uid_holds h JOIN sessions s ON s.token_hash = h.token_hash
    WHERE s.expires_at < ? OR s.revoked_at IS NOT NULL LIMIT ?)`).bind(endedBefore, limit)

// sessions that expired before `before`, at most `limit`
export const pruneSessionsStatement = (db: D1Database, before: number, limit: number) => db.prepare(`DELETE FROM sessions
  WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at < ? LIMIT ?)`).bind(before, limit)
