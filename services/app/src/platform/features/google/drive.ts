/*
  Author: Runor Ewhro
  description: drive sync's google tokens, with the app's google client (the one sign-in uses): exchanging a sign-in
               code for tokens and the google user, and renewing an access token. responses use the bodies the app's
               drive client reads (src/application/hooks/useGoogleDriveAuth.ts): google's token json, with `user`
               after an exchange, or `{ error }` with google's response as `details`. the server's routes (routes.ts)
               and the vite dev server both respond through these.
*/

import { GOOGLE_TOKEN_URL, tokenRequest, type OAuthClient } from '../../auth/oauthToken.ts'

const USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo'

// the app's google client, without its secret on a deployment that has none; the redirect address a code was issued
// for when the request names none
export interface DriveClient extends Partial<OAuthClient> {
  redirectUri: string
}

export interface DriveReply {
  body: Record<string, unknown>
  status: number
}

const reply = (body: Record<string, unknown>, status = 200): DriveReply => ({ body, status })

// a request body's fields; an unreadable body has none
export function fieldsOf(body: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const textField = (fields: Record<string, unknown>, name: string): string => typeof fields[name] === 'string' ? fields[name] : ''

const configured = (client: DriveClient): client is DriveClient & OAuthClient => !!client.clientId && !!client.clientSecret

// calls to google that may fail on the network; a failure is logged and answered as `failed`
async function guarded(failed: string, log: string, call: () => Promise<DriveReply>): Promise<DriveReply> {
  try {
    return await call()
  } catch (error) {
    console.error(log, error)
    return reply({ error: failed }, 500)
  }
}

// exchanges a sign-in code (`code`, and `redirectUri` when the page sent one) for tokens and the google user
export async function exchangeCode(client: DriveClient, fields: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<DriveReply> {
  const code = textField(fields, 'code')
  if (!code) return reply({ error: 'Missing authorization code' }, 400)
  if (!configured(client)) return reply({ error: 'Google OAuth server credentials are not configured' }, 500)
  return guarded('Token exchange failed', 'google auth code exchange failed', async () => {
    const response = await tokenRequest(GOOGLE_TOKEN_URL, client, { code, redirect_uri: textField(fields, 'redirectUri') || client.redirectUri,
      grant_type: 'authorization_code' }, fetchImpl)
    const tokens = await response.json() as Record<string, unknown>
    if (!response.ok) return reply({ error: 'Failed to exchange Google authorization code', details: tokens }, 400)
    const user = await (await fetchImpl(USERINFO_URL, { headers: { authorization: `Bearer ${String(tokens.access_token ?? '')}` } })).json()
    return reply({ ...tokens, user })
  })
}

// renews an access token from `refresh_token`
export async function refreshToken(client: DriveClient, fields: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<DriveReply> {
  const refresh = textField(fields, 'refresh_token')
  if (!refresh) return reply({ error: 'Missing refresh token' }, 400)
  if (!configured(client)) return reply({ error: 'Google OAuth server credentials are not configured' }, 500)
  return guarded('Token refresh failed', 'google token refresh failed', async () => {
    const response = await tokenRequest(GOOGLE_TOKEN_URL, client, { refresh_token: refresh, grant_type: 'refresh_token' }, fetchImpl)
    const tokens = await response.json() as Record<string, unknown>
    return response.ok ? reply(tokens) : reply({ error: 'Failed to refresh Google access token', details: tokens }, 400)
  })
}
