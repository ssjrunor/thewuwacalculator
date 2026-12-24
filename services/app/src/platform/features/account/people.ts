/*
  Author: Runor Ewhro
  description: resolves the person behind a uid: a linked uid's account with all its uids, or the uid alone. public
               views exclude unlisted and anonymous uids.
*/

import type { PlayerRef, RowLook } from '@app/contract/api'
import type { ProfileDoc } from '@app/contract/profile'
import { ownersOf } from '../../db/accounts.ts'
import { maskedSql } from '../../db/identity.ts'
import { refColumns, toRef, type RefColumns } from '../../db/people.ts'
import { slugOf } from '@app/contract/people'
import { shownDocuments } from '../documents/documents.ts'

export interface Person {
  // the account the uids are linked to; null for a uid on no account
  accountId: string | null
  // the uids whose builds a person's profile shows, oldest link first
  uids: string[]
}

// the person a uid belongs to: with `own` (the session has the uid), every uid of the account, else the uid and the
// account's publicly visible ones
export async function personOf(db: D1Database, uid: string, { own = false }: { own?: boolean } = {}): Promise<Person> {
  const { results } = await db.prepare(`SELECT s.account_id, s.uid, ${maskedSql('p')} AS masked,
      EXISTS (SELECT 1 FROM listed_players lp WHERE lp.uid = s.uid) AS listed
    FROM account_uids l JOIN account_uids s ON s.account_id = l.account_id JOIN players p ON p.uid = s.uid
    WHERE l.uid = ? ORDER BY s.linked_at, s.uid`).bind(uid)
    .all<{ account_id: string; uid: string; masked: 0 | 1; listed: 0 | 1 }>()
  if (!results.length) return { accountId: null, uids: [uid] }
  return { accountId: results[0].account_id,
    uids: results.filter((row) => row.uid === uid || own || (row.listed === 1 && row.masked === 0)).map((row) => row.uid) }
}

// how long an account's earlier slug redirects to it
const SLUG_KEEP_MS = 30 * 24 * 3600 * 1000

// an account's publicly visible uids (listed, not anonymous), oldest link first
const PUBLIC_UIDS = `SELECT l.uid, l.linked_at, p.hide_uid, p.last_name FROM account_uids l JOIN players p ON p.uid = l.uid
  WHERE l.account_id = ? AND ${maskedSql('p')} = 0 AND EXISTS (SELECT 1 FROM listed_players lp WHERE lp.uid = l.uid)
  ORDER BY l.linked_at, l.uid`

// the person at a slug (an account's current or unexpired earlier one) with their publicly visible uids and the
// heading uid: the first that shows its digits, else the first. null when there is no such account or visible uid
export async function personOfSlug(db: D1Database, slug: string, now: number): Promise<(Person & { face: string }) | null> {
  const owner = await db.prepare(`SELECT account_id FROM account_slugs WHERE slug = ? AND (until IS NULL OR until > ?)`)
    .bind(slug, now).first<{ account_id: string }>()
  if (!owner) return null
  const { results } = await db.prepare(PUBLIC_UIDS).bind(owner.account_id).all<{ uid: string; hide_uid: 0 | 1 }>()
  if (!results.length) return null
  return { accountId: owner.account_id, uids: results.map((row) => row.uid),
    face: (results.find((row) => row.hide_uid === 0) ?? results[0]).uid }
}

// the name for an account's slug: its profile's display name, else the in-game name of its first publicly visible uid
async function slugName(db: D1Database, accountId: string): Promise<string | null> {
  const [docs, first] = await Promise.all([shownDocuments(db, ['profile'], [accountId], false),
    db.prepare(`SELECT last_name FROM (${PUBLIC_UIDS}) WHERE last_name IS NOT NULL LIMIT 1`).bind(accountId).first<{ last_name: string }>()])
  return (docs.get(`profile:${accountId}`) as ProfileDoc | undefined)?.displayName ?? first?.last_name ?? null
}

// an account's current slug, remade when its name changed: the name's slug, or the first free of -2, -3 and so on.
// the replaced slug redirects for SLUG_KEEP_MS, or is deleted with `drop` (staff cleared the name). the table's keys
// resolve concurrent writers, and the loser reads the stored slug
export async function accountSlug(db: D1Database, accountId: string, now: number, { drop = false } = {}): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    const [current, name] = await Promise.all([
      db.prepare(`SELECT slug FROM account_slugs WHERE account_id = ? AND until IS NULL`).bind(accountId).first<{ slug: string }>(),
      slugName(db, accountId)])
    const base = slugOf(name)
    if (current && (current.slug === base || new RegExp(`^${base}-\\d+$`, 'u').test(current.slug))) return current.slug
    const { results } = await db.prepare(`SELECT slug, account_id FROM account_slugs
      WHERE (slug = ?1 OR slug LIKE ?1 || '-%') AND (until IS NULL OR until > ?2)`).bind(base, now)
      .all<{ slug: string; account_id: string }>()
    const held = new Set(results.filter((row) => row.account_id !== accountId).map((row) => row.slug))
    let slug = base
    for (let n = 2; held.has(slug); n += 1) slug = `${base}-${n}`
    try {
      await db.batch([
        drop ? db.prepare(`DELETE FROM account_slugs WHERE account_id = ? AND until IS NULL`).bind(accountId)
          : db.prepare(`UPDATE account_slugs SET until = ? WHERE account_id = ? AND until IS NULL`).bind(now + SLUG_KEEP_MS, accountId),
        // replace the slug's expired row, or this account's own earlier one
        db.prepare(`DELETE FROM account_slugs WHERE slug = ? AND (account_id = ? OR until <= ?)`).bind(slug, accountId, now),
        db.prepare(`INSERT INTO account_slugs (slug, account_id, until) VALUES (?, ?, NULL)`).bind(slug, accountId),
      ])
      return slug
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('UNIQUE')) throw error
    }
  }
}

// the public fields of a uid's account: its profile document, whether it is an angel's, and its address slug (null
// until its profile or /me is first read, which creates it)
export interface Shown {
  doc: ProfileDoc | undefined
  angel: boolean
  slug: string | null
}

// public profile documents of the accounts linked to these uids, with each account's angel flag, by uid
export async function profilesOf(db: D1Database, uids: string[]): Promise<(uid: string) => Shown | undefined> {
  const owners = await ownersOf(db, uids)
  const accounts = [...new Set([...owners.values()].map((owner) => owner.accountId))]
  const docs = accounts.length ? await shownDocuments(db, ['profile'], accounts, false) : new Map()
  return (uid) => {
    const owner = owners.get(uid)
    return owner ? { doc: docs.get(`profile:${owner.accountId}`) as ProfileDoc | undefined, angel: owner.angel, slug: owner.slug } : undefined
  }
}

// a profile's look for a row outside it: accent, approved images and framing, and the angel flag and second accent.
// untuned profiles (no accent, banner or angel role) have none unless `always` is set
export function rowLookOf(shown: Shown | undefined, always = false): RowLook | null {
  const doc = shown?.doc
  if (!shown || (!doc && !shown.angel) || (!always && !doc?.accent && !doc?.banner && !shown.angel)) return null
  return {
    displayName: doc?.displayName ?? null, accent: doc?.accent ?? null, avatar: doc?.avatar ?? null, banner: doc?.banner ?? null,
    avatarFrame: doc?.avatarFrame ?? null, bannerFrame: doc?.bannerFrame ?? null,
    ...(shown.angel ? { angel: true as const, accent2: doc?.accent2 ?? null } : {}),
  }
}

// account names in social responses (a blocked person): the profile display name, with the account's newest publicly
// visible uid as a player ref; an account without one has a name and no link
export async function accountRefs(db: D1Database, accountIds: Array<string | null>): Promise<(accountId: string | null) => PlayerRef> {
  const ids = [...new Set(accountIds.filter((id): id is string => id != null))]
  if (!ids.length) return () => ({ uid: null, buildId: null, name: null })
  const [docs, { results }] = await Promise.all([shownDocuments(db, ['profile'], ids, false),
    db.prepare(`SELECT l.account_id, ${refColumns('l.uid')} FROM account_uids l JOIN listed_players p ON p.uid = l.uid
      WHERE l.account_id IN (SELECT value FROM json_each(?)) AND NOT ${maskedSql('p')} ORDER BY l.linked_at DESC`)
      .bind(JSON.stringify(ids)).all<RefColumns & { account_id: string }>()])
  const faces = new Map<string, RefColumns>()
  for (const row of results) if (!faces.has(row.account_id)) faces.set(row.account_id, row)
  return (accountId) => {
    if (accountId == null) return { uid: null, buildId: null, name: null }
    const name = (docs.get(`profile:${accountId}`) as ProfileDoc | undefined)?.displayName ?? null
    const face = faces.get(accountId)
    return face ? { ...toRef(face), name: name ?? face.ref_name } : { uid: null, buildId: null, name }
  }
}
