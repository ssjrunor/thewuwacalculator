/*
  Author: Runor Ewhro
  description: people in social responses and between accounts: a player ref (a uid, or a shown build of a player who
               hides their uid, with their account's address), and blocks, which are by account. a feature that stores
               builds provides the sql for a player's shown build and a build's player (setRefSql).
*/

import type { PlayerRef } from '@app/contract/api'
import { uuidv7 } from '../shared/ids.ts'
import { maskedSql, type PlayerRow } from './identity.ts'

// the sql for a player's shown build (`uid` is a column expression) and for the uid of build `?1`; without a feature
// that stores builds, a player has none
let refSql: { buildOf: (uid: string) => string; uidOfBuild: string } = { buildOf: () => 'NULL', uidOfBuild: 'SELECT NULL AS uid WHERE 0' }
let refSqlGiven = false
export const setRefSql = (sql: typeof refSql) => { refSql = sql; refSqlGiven = true }
// whether a feature provided the sql (platform/features/extensions.ts unfilledExtensions)
export const refSqlSet = () => refSqlGiven

// a uid, or a build id
export const isUid = (ref: string) => /^\d{9}$/.test(ref)

// the listed player for a ref: by uid when the uid is shown, else through one of their listed builds. anonymous
// players match neither, so they cannot be followed, blocked or opened by ref
export function playerByRef(db: D1Database, ref: string) {
  return isUid(ref)
    ? db.prepare(`SELECT * FROM listed_players p WHERE uid = ? AND hide_uid = 0 AND NOT ${maskedSql('p')}`).bind(ref).first<PlayerRow>()
    : db.prepare(`SELECT p.* FROM listed_players p WHERE p.uid = (${refSql.uidOfBuild}) AND NOT ${maskedSql('p')}`).bind(ref).first<PlayerRow>()
}

// sql columns that select the player at `uid` (a column expression) as a PlayerRef, with alias `p` for their players
// row
export const refColumns = (uid: string) => `p.hide_uid AS ref_hidden, ${maskedSql('p')} AS ref_masked, p.last_name AS ref_name,
  ${uid} AS ref_uid, ${refSql.buildOf(uid)} AS ref_build, (SELECT s.slug FROM account_uids l JOIN account_slugs s
    ON s.account_id = l.account_id AND s.until IS NULL WHERE l.uid = ${uid}) AS ref_slug`

export interface RefColumns {
  ref_hidden: number | null
  ref_masked: number | null
  ref_name: string | null
  ref_uid: string | null
  ref_build: string | null
  // the uid's account's address slug; null for a uid on no account
  ref_slug: string | null
}

// a player ref for social responses, with their account's address when they have one; anonymous players get no uid,
// name, build or address
export const toRef = (row: RefColumns): PlayerRef => row.ref_masked
  ? { uid: null, buildId: null, name: null, anonymous: true }
  : { uid: row.ref_hidden ? null : row.ref_uid, buildId: row.ref_build, name: row.ref_name, ...(row.ref_slug ? { slug: row.ref_slug } : {}) }

// the PlayerRef of a uid, from its players row
export async function refOf(db: D1Database, uid: string): Promise<RefColumns> {
  return (await db.prepare(`SELECT ${refColumns('?1')} FROM players p WHERE p.uid = ?1`).bind(uid).first<RefColumns>())
    ?? { ref_hidden: null, ref_masked: null, ref_name: null, ref_uid: uid, ref_build: null, ref_slug: null }
}

// listed players as PlayerRefs, by uid, without banned ones
export async function listedRefs(db: D1Database, uids: string[]): Promise<Map<string, RefColumns>> {
  if (!uids.length) return new Map()
  const { results } = await db.prepare(`SELECT ${refColumns('p.uid')} FROM listed_players p WHERE p.uid IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...new Set(uids)])).all<RefColumns>()
  return new Map(results.map((row) => [row.ref_uid!, row]))
}

// the uid behind a ref for undoing a relation: any uid, or the player of any build
export async function uidForRemoval(db: D1Database, ref: string): Promise<string | null> {
  if (isUid(ref)) return ref
  return (await db.prepare(refSql.uidOfBuild).bind(ref).first<{ uid: string }>())?.uid ?? null
}

// blocks are by account, so a uid without an account cannot be blocked

// the most people an account can block
export const BLOCK_CAP = 1000

export const blockStatement = (db: D1Database, accountId: string, blocked: string, now: number) =>
  db.prepare('INSERT OR IGNORE INTO blocks (id, account_id, blocked_account, created_at) VALUES (?, ?, ?, ?)')
    .bind(uuidv7(now), accountId, blocked, now)

// removes a block by its id or by the blocked account
export const unblockStatement = (db: D1Database, accountId: string, ref: string, blocked: string | null) =>
  db.prepare('DELETE FROM blocks WHERE account_id = ?1 AND (id = ?2 OR blocked_account = ?3)').bind(accountId, ref, blocked)

export async function blockCount(db: D1Database, accountId: string): Promise<number> {
  return (await db.prepare('SELECT COUNT(*) AS n FROM blocks WHERE account_id = ?').bind(accountId).first<{ n: number }>())!.n
}

// whether account `by` blocks account `who`
export async function blocks(db: D1Database, by: string, who: string | null): Promise<boolean> {
  return who != null && (await db.prepare('SELECT 1 AS n FROM blocks WHERE account_id = ? AND blocked_account = ?').bind(by, who).first()) != null
}

interface BlockRow {
  id: string
  blocked_account: string
  created_at: number
}

// the people an account blocks, newest first
export async function blockRows(db: D1Database, accountId: string): Promise<BlockRow[]> {
  const { results } = await db.prepare('SELECT id, blocked_account, created_at FROM blocks WHERE account_id = ? ORDER BY created_at DESC')
    .bind(accountId).all<BlockRow>()
  return results
}

// the statements that delete an account's platform rows: its blocks both ways, its inbox, its profile and its
// appeals. sanctions remain recorded by subject id
export const deleteAccountPeopleStatements = (db: D1Database, accountId: string) => [
  db.prepare('DELETE FROM blocks WHERE account_id = ?1 OR blocked_account = ?1').bind(accountId),
  db.prepare('DELETE FROM notifications WHERE account_id = ?').bind(accountId),
  db.prepare(`DELETE FROM documents WHERE kind = 'profile' AND owner_id = ?`).bind(accountId),
  db.prepare('DELETE FROM appeals WHERE account_id = ?').bind(accountId),
]
