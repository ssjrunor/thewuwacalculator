/*
  Author: Runor Ewhro
  description: accounts, their logins, their linked uids and pending oauth sign-ins. an account is one person, reached
               through its logins, with the builds of all its linked uids.
*/

import { ROLES, rolesWithLook, type Role } from '@app/contract/permissions'
import { uuidv7 } from '../shared/ids.ts'

export type LoginProvider = 'discord' | 'google'

interface AccountRow {
  id: string
  created_at: number
  last_seen_at: number
  // when the follow feed was last read; null before the first read
  feed_seen_at: number | null
}

// the provider's profile at sign-in; image addresses are discord's built from its ids, or google's picture address
// checked and resized (platform/auth/oauth.ts), and other urls in its response are discarded
export interface ProviderProfile {
  name: string | null
  avatarUrl: string | null
  bannerUrl: string | null
  // `#rrggbb`
  accent: string | null
}

interface LoginRow {
  provider: LoginProvider
  subject: string
  account_id: string
  created_at: number
  last_used_at: number
  // a ProviderProfile as json, or null
  profile: string | null
}

interface LinkRow {
  uid: string
  account_id: string
  claim_id: string
  linked_at: number
}

export const getAccount = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<AccountRow>()

export function insertAccountStatement(db: D1Database, now: number) {
  const id = uuidv7(now)
  return { id, statement: db.prepare(`INSERT INTO accounts (id, created_at, last_seen_at) VALUES (?, ?, ?)`).bind(id, now, now) }
}

export const touchAccountStatement = (db: D1Database, id: string, now: number) =>
  db.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?').bind(now, id)

// roles

// the roles with the premium look, as a sql list
const ANGEL_ROLES = `(${rolesWithLook('angel').map((role) => `'${role}'`).join(', ') || "''"})`

// this account's roles, highest rank first, without names missing from the contract
export async function rolesOf(db: D1Database, accountId: string): Promise<Role[]> {
  const { results } = await db.prepare('SELECT role FROM account_roles WHERE account_id = ?').bind(accountId).all<{ role: string }>()
  const held = new Set(results.map((row) => row.role))
  return ROLES.filter((role) => held.has(role))
}

export const grantRoleStatement = (db: D1Database, accountId: string, role: Role, grantedBy: string, now: number) =>
  db.prepare('INSERT OR IGNORE INTO account_roles (account_id, role, granted_at, granted_by) VALUES (?, ?, ?, ?)').bind(accountId, role, now, grantedBy)

export const revokeRoleStatement = (db: D1Database, accountId: string, role: Role) =>
  db.prepare('DELETE FROM account_roles WHERE account_id = ? AND role = ?').bind(accountId, role)

// every account with this role, earliest granted first
export async function roleHolders(db: D1Database, role: Role): Promise<Array<{ id: string; granted_at: number; granted_by: string }>> {
  const { results } = await db.prepare('SELECT account_id AS id, granted_at, granted_by FROM account_roles WHERE role = ? ORDER BY granted_at, account_id')
    .bind(role).all<{ id: string; granted_at: number; granted_by: string }>()
  return results
}

// logins

export const loginFor = (db: D1Database, provider: LoginProvider, subject: string) =>
  db.prepare('SELECT * FROM account_logins WHERE provider = ? AND subject = ?').bind(provider, subject).first<LoginRow>()

export async function loginsOf(db: D1Database, accountId: string): Promise<LoginRow[]> {
  const { results } = await db.prepare('SELECT * FROM account_logins WHERE account_id = ? ORDER BY created_at')
    .bind(accountId).all<LoginRow>()
  return results
}

export const insertLoginStatement = (db: D1Database, login: { provider: LoginProvider; subject: string; accountId: string;
  profile: ProviderProfile | null }, now: number) =>
  db.prepare(`INSERT INTO account_logins (provider, subject, account_id, created_at, last_used_at, profile) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(login.provider, login.subject, login.accountId, now, now, login.profile ? JSON.stringify(login.profile) : null)

export const touchLoginStatement = (db: D1Database, login: { provider: LoginProvider; subject: string; profile: ProviderProfile | null },
  now: number) =>
  db.prepare('UPDATE account_logins SET last_used_at = ?, profile = ? WHERE provider = ? AND subject = ?')
    .bind(now, login.profile ? JSON.stringify(login.profile) : null, login.provider, login.subject)

// the newest provider profile among an account's logins and its provider, or null when none has one
export async function providerProfileOf(db: D1Database, accountId: string): Promise<{ provider: LoginProvider; profile: ProviderProfile } | null> {
  const row = await db.prepare(`SELECT provider, profile FROM account_logins WHERE account_id = ? AND profile IS NOT NULL
    ORDER BY last_used_at DESC LIMIT 1`).bind(accountId).first<{ provider: LoginProvider; profile: string }>()
  return row ? { provider: row.provider, profile: JSON.parse(row.profile) as ProviderProfile } : null
}

export const deleteLoginStatement = (db: D1Database, accountId: string, provider: LoginProvider) =>
  db.prepare('DELETE FROM account_logins WHERE account_id = ? AND provider = ?').bind(accountId, provider)

// linked uids

export const linkOf = (db: D1Database, uid: string) =>
  db.prepare('SELECT * FROM account_uids WHERE uid = ?').bind(uid).first<LinkRow>()

// an account's linked uids with each player's latest name, oldest link first
export async function linksOf(db: D1Database, accountId: string): Promise<Array<LinkRow & { last_name: string | null }>> {
  const { results } = await db.prepare(`SELECT l.*, p.last_name FROM account_uids l LEFT JOIN players p ON p.uid = l.uid
    WHERE l.account_id = ? ORDER BY l.linked_at`).bind(accountId).all<LinkRow & { last_name: string | null }>()
  return results
}

// link a uid proved by a fresh card to an account, and unlink it from any other
export const linkUidStatement = (db: D1Database, link: { uid: string; accountId: string; claimId: string }, now: number) =>
  db.prepare(`INSERT INTO account_uids (uid, account_id, claim_id, linked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (uid) DO UPDATE SET account_id = excluded.account_id, claim_id = excluded.claim_id, linked_at = excluded.linked_at`)
    .bind(link.uid, link.accountId, link.claimId, now)

export const unlinkUidStatement = (db: D1Database, uid: string) =>
  db.prepare('DELETE FROM account_uids WHERE uid = ?').bind(uid)

// each uid's linked account and whether it has the angel look, for the linked uids
export async function ownersOf(db: D1Database, uids: string[]): Promise<Map<string, { accountId: string; angel: boolean; slug: string | null }>> {
  if (!uids.length) return new Map()
  const { results } = await db.prepare(`SELECT l.uid, l.account_id,
      EXISTS (SELECT 1 FROM account_roles r WHERE r.account_id = l.account_id AND r.role IN ${ANGEL_ROLES}) AS angel,
      (SELECT s.slug FROM account_slugs s WHERE s.account_id = l.account_id AND s.until IS NULL) AS slug
    FROM account_uids l WHERE l.uid IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify([...new Set(uids)])).all<{ uid: string; account_id: string; angel: 0 | 1; slug: string | null }>()
  return new Map(results.map((row) => [row.uid, { accountId: row.account_id, angel: row.angel === 1, slug: row.slug }]))
}

// an account's current address slug, or null before one is made
export const currentSlugOf = async (db: D1Database, accountId: string): Promise<string | null> =>
  (await db.prepare(`SELECT slug FROM account_slugs WHERE account_id = ? AND until IS NULL`).bind(accountId).first<{ slug: string }>())?.slug ?? null

// whether this account has a role with the angel look
export async function isAngel(db: D1Database, accountId: string | null): Promise<boolean> {
  if (!accountId) return false
  const row = await db.prepare(`SELECT 1 AS yes FROM account_roles WHERE account_id = ? AND role IN ${ANGEL_ROLES} LIMIT 1`)
    .bind(accountId).first<{ yes: 1 }>()
  return !!row
}

// sql for a 0/1 column: whether account `?n` has the angel look
export const angelSql = (param: string) => `EXISTS (SELECT 1 FROM account_roles WHERE account_id = ${param} AND role IN ${ANGEL_ROLES})`

// the account each of these uids is linked to, for every uid that has one
export async function accountsOf(db: D1Database, uids: string[]): Promise<Map<string, string>> {
  if (!uids.length) return new Map()
  const { results } = await db.prepare('SELECT uid, account_id FROM account_uids WHERE uid IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...new Set(uids)])).all<{ uid: string; account_id: string }>()
  return new Map(results.map((row) => [row.uid, row.account_id]))
}

// statements deleting an account and every row referencing it: logins, its drive grant, links, roles, sessions and
// media rows (the caller erases the media bytes). its audit entries remain
export const deleteAccountStatements = (db: D1Database, id: string, now: number) => [
  db.prepare('DELETE FROM google_drive WHERE account_id = ?').bind(id),
  db.prepare('DELETE FROM account_uids WHERE account_id = ?').bind(id),
  db.prepare('DELETE FROM account_logins WHERE account_id = ?').bind(id),
  db.prepare('DELETE FROM account_roles WHERE account_id = ?').bind(id),
  db.prepare(`UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL`).bind(now, id),
  db.prepare('DELETE FROM media WHERE account_id = ?').bind(id),
  db.prepare('DELETE FROM account_slugs WHERE account_id = ?').bind(id),
  db.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
]

// sign-in states

interface OAuthStateRow {
  state_hash: string
  // a sign-in's provider, or 'discord_roles' for a linked roles connect (platform/features/discord/roles.ts)
  provider: LoginProvider | 'discord_roles'
  verifier: string
  return_to: string
  token_hash: string | null
  created_at: number
  expires_at: number
}

export const insertOAuthStateStatement = (db: D1Database, state: Omit<OAuthStateRow, 'created_at'>, now: number) =>
  db.prepare(`INSERT INTO oauth_states (state_hash, provider, verifier, return_to, token_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(state.state_hash, state.provider, state.verifier, state.return_to, state.token_hash, now, state.expires_at)

// reads and deletes a sign-in state; returns nothing for an expired one
export const takeOAuthState = (db: D1Database, stateHash: string, now: number) =>
  db.prepare('DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING *').bind(stateHash, now).first<OAuthStateRow>()

export const setSessionAccountStatement = (db: D1Database, tokenHash: string, accountId: string, expiresAt: number) =>
  db.prepare('UPDATE sessions SET account_id = ?, expires_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(accountId, expiresAt, tokenHash)

export const insertAccountSessionStatement = (db: D1Database, session: { tokenHash: string; accountId: string; now: number; expiresAt: number }) =>
  db.prepare(`INSERT INTO sessions (token_hash, account_id, claim_id, created_at, expires_at, revoked_at) VALUES (?, ?, NULL, ?, ?, NULL)`)
    .bind(session.tokenHash, session.accountId, session.now, session.expiresAt)

// expired pending sign-ins, at most `limit`
export const pruneOAuthStatesStatement = (db: D1Database, now: number, limit: number) => db.prepare(`DELETE FROM oauth_states
  WHERE state_hash IN (SELECT state_hash FROM oauth_states WHERE expires_at < ? LIMIT ?)`).bind(now, limit)

// accounts with no current address slug, at most `limit`
export async function accountsWithoutSlug(db: D1Database, limit: number): Promise<string[]> {
  const { results } = await db.prepare(`SELECT a.id FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM account_slugs s
    WHERE s.account_id = a.id AND s.until IS NULL) LIMIT ?`).bind(limit).all<{ id: string }>()
  return results.map((row) => row.id)
}
