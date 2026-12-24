/*
  Author: Runor Ewhro
  description: creates session tokens and serializes scoped authentication cookies.
*/

import { hmacSha256Hex } from '../shared/hash.ts'
import { randomToken } from '../shared/ids.ts'

export const SESSION_COOKIE = 'twc_session'
// a curator's acting session cookie, separate from twc_session (platform/auth/acting.ts)
export const ACT_COOKIE = 'twc_act'
// every app route is under /api
const PATH = '/api'
// the cookie names set on /api/lb: read, and replaced by the names above on the next response (carryCookies)
const EARLIER_COOKIES: Readonly<Record<string, string>> = { [SESSION_COOKIE]: 'lb_session', [ACT_COOKIE]: 'lb_act' }
const EARLIER_PATH = '/api/lb'

// a live session: a signed-in account's, or a claim session's (no account, only uids claimed with fresh cards); both
// apply to all their uids (platform/db/identity.ts sessionUids)
export interface SessionActor {
  tokenHash: string
  accountId: string | null
  expiresAt: number
  // a suspended account's session can only read its sanctions and appeal them
  stopped?: boolean
  // the curator's account while a curator acts as the account or uid (platform/auth/acting.ts)
  actedBy?: string
}

// cookie max age, longer than any session, with expiry checked on the server; browsers cap cookies at 400 days
export const SESSION_COOKIE_MAX_AGE_S = 400 * 86_400

// a cookie's value, under its name or its /api/lb name
export const readSessionCookie = (request: Request, name: string): string | null =>
  readCookie(request, name) ?? (EARLIER_COOKIES[name] ? readCookie(request, EARLIER_COOKIES[name]) : null)

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=') || null
  }
  return null
}

export const sessionTokenHash = (sessionKey: string, token: string): Promise<string> =>
  hmacSha256Hex(sessionKey, `session:${token}`)

// the cookie contains only the random token; the database stores its session-keyed HMAC
export async function newSessionToken(sessionKey: string): Promise<{ token: string; tokenHash: string }> {
  const token = randomToken(32)
  return { token, tokenHash: await sessionTokenHash(sessionKey, token) }
}

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=${maxAgeSeconds}`
}

export const clearedSessionCookie = (): string =>
  `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=0`

export const actCookie = (token: string, maxAgeSeconds: number): string =>
  `${ACT_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=${maxAgeSeconds}`

export const clearedActCookie = (): string => `${ACT_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=0`

// the cookie that ends a session; for an acting session, the curator's own session continues
export const endedCookie = (session: Pick<SessionActor, 'actedBy'> | null): string =>
  session?.actedBy ? clearedActCookie() : clearedSessionCookie()

// moves the /api/lb cookies a request sent to the names above: each is cleared on its /api/lb path, and its token is
// set under the current name unless the request already has that cookie or the response sets it
export function carryCookies(request: Request, response: Response): Response {
  const moves = Object.entries(EARLIER_COOKIES).flatMap(([name, earlier]) => {
    const token = readCookie(request, earlier)
    return token ? [{ name, earlier, token }] : []
  })
  if (!moves.length || response.status === 101) return response
  const carried = new Response(response.body, response)
  const set = carried.headers.get('set-cookie') ?? ''
  for (const { name, earlier, token } of moves) {
    carried.headers.append('set-cookie', `${earlier}=; HttpOnly; Secure; SameSite=Lax; Path=${EARLIER_PATH}; Max-Age=0`)
    if (readCookie(request, name) || set.includes(`${name}=`)) continue
    carried.headers.append('set-cookie', `${name}=${token}; HttpOnly; Secure; SameSite=Lax; Path=${PATH}; Max-Age=${SESSION_COOKIE_MAX_AGE_S}`)
  }
  return carried
}
