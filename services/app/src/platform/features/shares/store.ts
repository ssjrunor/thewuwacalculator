/*
  Author: Runor Ewhro
  description: anonymous shares for the app's compact share links, in the SHARES kv namespace the site's share pages
               also read (src/cloudflare/sharePages.ts). responses use the bodies the app's share client reads
               (src/shared/lib/shareCodec.ts): `{ error }` on a refusal, `{ token, url }` for a new share, and a
               share's stored json as it was sent.
*/

import { json } from '../../http/envelope.ts'
import { randomToken } from '../../shared/ids.ts'

// the part of kv a share needs; tests pass a map
export interface ShareKv {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
}

const SHARE_KEY_PREFIX = 'share:v1:'
const RATE_KEY_PREFIX = 'share-rate:v1:'
const SHARE_TTL_SECONDS = 90 * 86_400
// shares a client address can make per hour, counted in kv
const RATE_TTL_SECONDS = 3600
const MAX_SHARES_PER_RATE_WINDOW = 60
const MAX_SHARE_BYTES = 512 * 1024
// the tokens the share pages and the app accept
const SHARE_TOKEN = /^[A-Za-z0-9_-]{16,96}$/
// 24 random bytes: a 32-character token
const TOKEN_BYTES = 24
const TOKEN_ATTEMPTS = 5

const refusal = (error: string, status: number): Response => json({ error }, { status })

// the stored text of a share: an app export (`source`, `kind`, `version`) of at most MAX_SHARE_BYTES, or null
function shareText(body: string): string | null {
  if (!body.trim() || new TextEncoder().encode(body).byteLength > MAX_SHARE_BYTES) return null
  try {
    const record = JSON.parse(body) as Record<string, unknown> | null
    if (!record || typeof record !== 'object') return null
    if (record.source !== 'wuwa-calculator' || typeof record.kind !== 'string' || record.kind.length > 80
      || typeof record.version !== 'number' || !Number.isFinite(record.version)) return null
    return JSON.stringify(record)
  } catch {
    return null
  }
}

async function unusedToken(store: ShareKv): Promise<string | null> {
  for (let attempt = 0; attempt < TOKEN_ATTEMPTS; attempt += 1) {
    const token = randomToken(TOKEN_BYTES)
    if (!await store.get(SHARE_KEY_PREFIX + token)) return token
  }
  return null
}

// counts one share for the client address; false once the address is over its hourly count
async function withinRate(store: ShareKv, client: string): Promise<boolean> {
  const key = `${RATE_KEY_PREFIX}${client.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120) || 'anonymous'}`
  const current = Number(await store.get(key) ?? '0')
  const count = Number.isFinite(current) ? current : 0
  if (count >= MAX_SHARES_PER_RATE_WINDOW) return false
  await store.put(key, String(count + 1), { expirationTtl: RATE_TTL_SECONDS })
  return true
}

// stores a share and returns its token and its link on the app's origin
export async function createShare(store: ShareKv | undefined, body: string, client: string, origin: string): Promise<Response> {
  if (!store) return refusal('Share storage is not configured', 500)
  if (!await withinRate(store, client)) return refusal('Too many share requests', 429)
  const text = shareText(body)
  if (!text) return refusal('Invalid or oversized share payload', 400)
  const token = await unusedToken(store)
  if (!token) return refusal('Could not allocate share token', 503)
  await store.put(SHARE_KEY_PREFIX + token, text, { expirationTtl: SHARE_TTL_SECONDS })
  const url = new URL('/modulation', origin)
  url.searchParams.set('s', token)
  return json({ token, url: url.toString() })
}

// a share's stored json
export async function readShare(store: ShareKv | undefined, token: string): Promise<Response> {
  if (!store) return refusal('Share storage is not configured', 500)
  if (!SHARE_TOKEN.test(token)) return refusal('Invalid share token', 400)
  const text = await store.get(SHARE_KEY_PREFIX + token)
  if (!text) return refusal('Share not found', 404)
  return new Response(text, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } })
}
