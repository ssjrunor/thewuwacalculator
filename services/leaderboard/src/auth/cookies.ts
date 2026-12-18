/*
  Author: Runor Ewhro
  description: creates session tokens and serializes scoped authentication cookies.
*/

import { hmacSha256Hex } from '../shared/hash.ts'
import { randomToken } from '../shared/ids.ts'

export const SESSION_COOKIE = 'lb_session'
// a curator's acting session cookie, separate from lb_session (auth/acting.ts)
export const ACT_COOKIE = 'lb_act'

// a live session: a signed-in account's, or a claim session's (no account, only uids claimed with fresh cards); both
// act for all their uids (db/identity.ts sessionUids)
export interface SessionActor {
  tokenHash: string
  accountId: string | null
  expiresAt: number
  // a suspended account's session can only read its sanctions and appeal them
  stopped?: boolean
  // the curator's account while a curator acts as the account or uid (auth/acting.ts)
  actedBy?: string
}

// cookie max age, longer than any session, with expiry checked on the server; browsers cap cookies at 400 days
export const SESSION_COOKIE_MAX_AGE_S = 400 * 86_400

export function readCookie(request: Request, name: string): string | null {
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
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=${maxAgeSeconds}`
}

export const clearedSessionCookie = (): string =>
  `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=0`

export const actCookie = (token: string, maxAgeSeconds: number): string =>
  `${ACT_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=${maxAgeSeconds}`

export const clearedActCookie = (): string => `${ACT_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=0`

// the cookie that ends a session; for an acting session, the curator's own session continues
export const endedCookie = (session: Pick<SessionActor, 'actedBy'> | null): string =>
  session?.actedBy ? clearedActCookie() : clearedSessionCookie()
