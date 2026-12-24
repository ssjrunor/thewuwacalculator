/*
  Author: Runor Ewhro
  description: GET /profiles, the profiles index: one page of the uids with a public profile and a visible build, in
               one of four orders, filtered by server or by a name or uid search, and edge-cached for a short window.
*/

import type { ProfileListRow, ProfileSort, ProfilesResponse } from '@lb/contract/api'
import { slugOf } from '@app/contract/people'
import type { ApiEnv } from '../../../env.ts'
import { HttpError } from '../../../platform/http/envelope.ts'
import { formsOf } from './crossBoard.ts'
import { profilesOf, rowLookOf } from '../../../platform/features/account/people.ts'

const PAGE = 50

const MAX_PAGE = 100

export const PROFILES_CACHE_S = 30

export const PROFILES_WINDOW_MS = 30_000

// the listed set, in the exact words of the players_profiles_* partial indexes, then the ban check, which the indexes
// cannot express
const LISTED = `p.anonymous = 0 AND p.listed_boards > 0
  AND p.uid NOT IN (SELECT uid FROM banned_uids)`

// each order's columns and natural direction; a reversed order flips every column
const ORDERS: Record<ProfileSort, { columns: string[]; desc: boolean }> = {
  upload: { columns: ['p.last_seen_at', 'p.uid'], desc: true },
  age: { columns: ['p.first_seen_at', 'p.uid'], desc: false },
  builds: { columns: ['p.builds', 'p.last_seen_at', 'p.uid'], desc: true },
  name: { columns: ['p.last_name COLLATE NOCASE', 'p.uid'], desc: false },
}

interface ProfileFilter {
  sort: ProfileSort
  reverse: boolean
  region: string | null
  q: string
  offset: number
  limit: number
}

export function parseProfilesQuery(params: URLSearchParams): ProfileFilter {
  const sort = params.get('sort') ?? 'upload'
  if (!(sort in ORDERS)) throw new HttpError('bad_request', 'sort is upload, age, builds or name')
  const region = params.get('region') || null
  if (region != null && !/^[1-9]$/.test(region)) throw new HttpError('bad_request', "region is a uid's first digit")
  const offset = Number(params.get('offset') ?? 0)
  const limit = Number(params.get('limit') ?? PAGE)
  if (!Number.isSafeInteger(offset) || offset < 0) throw new HttpError('bad_request', 'offset is 0 or more')
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new HttpError('bad_request', `limit is 1 to ${MAX_PAGE}`)
  return { sort: sort as ProfileSort, reverse: params.get('reverse') === '1', region, q: (params.get('q') ?? '').trim().slice(0, 40), offset, limit }
}

const likeText = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`)

// the conditions added to the listed set, with their binds
function filterOf(filter: ProfileFilter): { sql: string; binds: unknown[] } {
  const parts: string[] = []
  const binds: unknown[] = []
  // a server filter excludes hidden uids, whose server is also hidden (+region excludes players_region, which has every
  // uid of the server, so the order's smaller partial index is used)
  if (filter.region) { parts.push('+p.region = ? AND p.hide_uid = 0'); binds.push(filter.region) }
  const digits = filter.q.replace(/\s/g, '')
  if (/^\d+$/.test(digits)) {
    // digits match the start of a shown uid; a hidden uid is excluded
    parts.push(`p.hide_uid = 0 AND p.uid LIKE ? ESCAPE '\\'`)
    binds.push(`${digits}%`)
  } else if (filter.q) {
    const like = `%${likeText(filter.q)}%`
    // the uid's own name, or its account's display name or address handle (/p/<slug>); the query is made into a slug for
    // the handle, so "@SSJ Runor" finds ssj-runor
    const slug = /[\p{L}\p{N}]/u.test(filter.q) ? slugOf(filter.q) : null
    parts.push(`(p.last_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM account_uids a JOIN documents d ON d.kind = 'profile' AND d.owner_id = a.account_id
      WHERE a.uid = p.uid AND json_extract(d.body, '$.displayName') LIKE ? ESCAPE '\\')${slug ? `
      OR EXISTS (SELECT 1 FROM account_uids a JOIN account_slugs s ON s.account_id = a.account_id AND s.until IS NULL
      WHERE a.uid = p.uid AND s.slug LIKE ? ESCAPE '\\')` : ''})`)
    binds.push(like, like)
    if (slug) binds.push(`%${likeText(slug)}%`)
  }
  return { sql: parts.length ? ` AND ${parts.join(' AND ')}` : '', binds }
}

type ListedRow = {
  uid: string; last_name: string | null; region: string | null; hide_uid: 0 | 1; builds: number
  first_seen_at: number; last_seen_at: number; listed: string
}

export async function profiles(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, filter: ProfileFilter): Promise<ProfilesResponse> {
  const db = env.DB
  const where = filterOf(filter)
  const order = ORDERS[filter.sort]
  const dir = order.desc !== filter.reverse ? 'DESC' : 'ASC'
  const [counted, page] = await db.batch<{ n: number } | ListedRow>([
    db.prepare(`SELECT COUNT(*) AS n FROM players p WHERE ${LISTED}${where.sql}`).bind(...where.binds),
    // the uid's newest visible builds (player_boards.active, ranked or not), for its resonators and a hidden uid's link
    db.prepare(`SELECT p.uid, p.last_name, p.region, p.hide_uid, p.builds, p.first_seen_at, p.last_seen_at,
        (SELECT json_group_array(b.active) FROM (SELECT active FROM player_boards
          WHERE uid = p.uid AND active IS NOT NULL ORDER BY COALESCE(listed_at, updated_at) DESC LIMIT 3) b) AS listed
      FROM players p WHERE ${LISTED}${where.sql}
      ORDER BY ${order.columns.map((column) => `${column} ${dir}`).join(', ')} LIMIT ? OFFSET ?`)
      .bind(...where.binds, filter.limit, filter.offset),
  ])
  const rows = (page.results as ListedRow[]).map((row) => ({ ...row, listed: JSON.parse(row.listed) as string[] }))
  const [profile, form] = await Promise.all([profilesOf(db, rows.map((row) => row.uid)), formsOf(env, rows.flatMap((row) => row.listed))])
  return {
    total: (counted.results[0] as { n: number } | undefined)?.n ?? 0,
    offset: filter.offset,
    rows: rows.map((row): ProfileListRow => {
      const owner = profile(row.uid)
      const shown = row.hide_uid === 0
      return {
        uid: shown ? row.uid : null, buildId: row.listed[0] ?? '', name: row.last_name, region: shown ? row.region : null,
        builds: row.builds, resonators: row.listed.map((id) => form(id)!), firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at,
        look: rowLookOf(owner, true), bio: owner?.doc?.bio ?? null, ...(owner?.slug ? { slug: owner.slug } : {}),
      }
    }),
  }
}

// the number of uids in the index, shown in the page navigation
export async function profileCount(db: D1Database): Promise<number> {
  return (await db.prepare(`SELECT COUNT(*) AS n FROM players p WHERE ${LISTED}`).first<{ n: number }>())?.n ?? 0
}
