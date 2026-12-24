/*
  Author: Runor Ewhro
  description: discord_roles rows (src/platform/features/discord/roles.ts): one per discord user with connected linked roles,
               with the sealed tokens, the last tier discord accepted, and the `due` flag for the sync pass. changes
               to an account's uids, discord login or listed builds mark its rows due.
*/

export interface RoleRow {
  discord_id: string
  // sealed (platform/auth/seal.ts)
  access_token: string
  refresh_token: string
  expires_at: number
  tier: number | null
  due: 0 | 1
  checked_at: number
}

const COLUMNS = 'discord_id, access_token, refresh_token, expires_at, tier, due, checked_at'

// store a connect's new tokens with a null tier, which makes the sync push once
export const upsertRoleStatement = (db: D1Database, row: { discordId: string; accessToken: string; refreshToken: string; expiresAt: number },
  now: number) => db.prepare(`INSERT INTO discord_roles (discord_id, access_token, refresh_token, expires_at, tier, due, checked_at, linked_at)
    VALUES (?1, ?2, ?3, ?4, NULL, 1, ?5, ?5) ON CONFLICT (discord_id) DO UPDATE SET access_token = excluded.access_token,
    refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, tier = NULL, due = 1`)
  .bind(row.discordId, row.accessToken, row.refreshToken, row.expiresAt, now)

export async function roleRowsOf(db: D1Database, ids: string[]): Promise<RoleRow[]> {
  if (!ids.length) return []
  const { results } = await db.prepare(`SELECT ${COLUMNS} FROM discord_roles WHERE discord_id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids)).all<RoleRow>()
  return results
}

// the due rows, then rows last checked before `staleBefore` (oldest first), at most `limit` in all
export async function roleRowsToSync(db: D1Database, limit: number, staleBefore: number | null): Promise<RoleRow[]> {
  const { results: due } = await db.prepare(`SELECT ${COLUMNS} FROM discord_roles WHERE due = 1 LIMIT ?`).bind(limit).all<RoleRow>()
  if (staleBefore == null || due.length >= limit) return due
  const { results: stale } = await db.prepare(`SELECT ${COLUMNS} FROM discord_roles WHERE due = 0 AND checked_at < ?
    ORDER BY checked_at LIMIT ?`).bind(staleBefore, limit - due.length).all<RoleRow>()
  return [...due, ...stale]
}

export const setTokensStatement = (db: D1Database, discordId: string, tokens: { accessToken: string; refreshToken: string; expiresAt: number }) =>
  db.prepare('UPDATE discord_roles SET access_token = ?, refresh_token = ?, expires_at = ? WHERE discord_id = ?')
    .bind(tokens.accessToken, tokens.refreshToken, tokens.expiresAt, discordId)

// marks a row checked: stores the tier accepted by discord and clears `due`
export const checkedStatement = (db: D1Database, discordId: string, tier: number | null, now: number) =>
  db.prepare('UPDATE discord_roles SET tier = ?, due = 0, checked_at = ? WHERE discord_id = ?').bind(tier, now, discordId)

// mark a row whose push failed as due for the next pass and last in the stale order
export const retryStatement = (db: D1Database, discordId: string, now: number) =>
  db.prepare('UPDATE discord_roles SET due = 1, checked_at = ? WHERE discord_id = ?').bind(now, discordId)

export const deleteRoleStatement = (db: D1Database, discordId: string) =>
  db.prepare('DELETE FROM discord_roles WHERE discord_id = ?').bind(discordId)

// mark the rows of an account's discord login due; in a batch that removes the login, this statement runs first
export const dueOfAccountStatement = (db: D1Database, accountId: string) =>
  db.prepare(`UPDATE discord_roles SET due = 1 WHERE due = 0 AND discord_id IN (SELECT subject FROM account_logins
    WHERE account_id = ? AND provider = 'discord')`).bind(accountId)

// mark the rows of the accounts the uids are linked to due (board outbox standings, leaderboard/db/projections.ts)
export const dueOfUidsStatement = (db: D1Database, uids: string[]) =>
  db.prepare(`UPDATE discord_roles SET due = 1 WHERE due = 0 AND discord_id IN (SELECT l.subject FROM json_each(?) j
    JOIN account_uids u ON u.uid = j.value JOIN account_logins l ON l.account_id = u.account_id AND l.provider = 'discord')`)
    .bind(JSON.stringify(uids))

export async function roleCounts(db: D1Database): Promise<{ links: number; due: number; tiers: Record<string, number> }> {
  const { results } = await db.prepare('SELECT tier, due, COUNT(*) AS n FROM discord_roles GROUP BY tier, due')
    .all<{ tier: number | null; due: number; n: number }>()
  const tiers: Record<string, number> = {}
  let links = 0, due = 0
  for (const row of results) {
    links += row.n
    if (row.due) due += row.n
    tiers[String(row.tier ?? 'unsent')] = (tiers[String(row.tier ?? 'unsent')] ?? 0) + row.n
  }
  return { links, due, tiers }
}
