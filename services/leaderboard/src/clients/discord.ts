/*
  Author: Runor Ewhro
  description: the discord api calls for linked roles: connect authorization, token exchange and refresh, the user's
               role connection, and the app's connection metadata (bot token).
*/

// the code grant uses the client secret without pkce, which discord refuses (invalid_scope) with
//   role_connections.write; scopes are identify and role_connections.write
// tests substitute DiscordApi through ApiServices.discord

import type { ApiEnv } from '../env.ts'

const API = 'https://discord.com/api/v10'
const SCOPE = 'identify role_connections.write'

// an access token with its refresh token, as discord granted them
export interface Grant {
  accessToken: string
  refreshToken: string
  expiresAt: number
}

// a role connection: the platform name and username on the user's profile, and the metadata values that role
// requirements compare (integers as decimal strings)
export interface RoleConnection {
  platformName: string
  platformUsername: string | null
  metadata: Record<string, string>
}

// one metadata record a role requirement can compare (discord's ApplicationRoleConnectionMetadata)
export interface MetadataRecord {
  // 3: integer equal
  type: number
  key: string
  name: string
  description: string
}

// 'expired': the access token was refused; 'limited': discord rate limited the call
export type PushResult = 'ok' | 'expired' | 'limited' | 'failed'

export interface DiscordApi {
  authorizeUrl(request: { state: string; redirectUri: string }): string
  // the grant and the discord id that approved it; null when discord refused the code or a scope is missing
  exchange(request: { code: string; redirectUri: string }, now: number): Promise<{ grant: Grant; userId: string } | null>
  // a renewed grant, 'revoked' when the user removed the app, or null for any other failure
  refresh(refreshToken: string, now: number): Promise<Grant | 'revoked' | null>
  push(accessToken: string, connection: RoleConnection): Promise<PushResult>
  registerMetadata(records: MetadataRecord[]): Promise<MetadataRecord[]>
}

// whether linked roles are configured: the discord client id and secret
export const discordConfigured = (env: Pick<ApiEnv, 'DISCORD_CLIENT_ID' | 'DISCORD_CLIENT_SECRET'>) =>
  !!env.DISCORD_CLIENT_ID && !!env.DISCORD_CLIENT_SECRET

function grantOf(body: Record<string, unknown>, now: number): Grant | null {
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = body
  if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || typeof expiresIn !== 'number') return null
  return { accessToken, refreshToken, expiresAt: now + expiresIn * 1000 }
}

export function discordApi(env: Pick<ApiEnv, 'DISCORD_CLIENT_ID' | 'DISCORD_CLIENT_SECRET' | 'DISCORD_BOT_TOKEN'>,
  fetchImpl: typeof fetch = fetch): DiscordApi {
  const clientId = env.DISCORD_CLIENT_ID ?? ''
  const clientSecret = env.DISCORD_CLIENT_SECRET ?? ''
  const token = (body: Record<string, string>) => fetchImpl(`${API}/oauth2/token`, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ ...body, client_id: clientId, client_secret: clientSecret }) })

  return {
    authorizeUrl({ state, redirectUri }) {
      const url = new URL('https://discord.com/oauth2/authorize')
      // scopes are separated by %20, as in discord's docs; URLSearchParams writes a literal '+' as %2B, so every '+' in its
      // output is a space
      url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, scope: SCOPE, state, redirect_uri: redirectUri,
        prompt: 'consent' }).toString().replace(/\+/g, '%20')
      return url.toString()
    },
    async exchange({ code, redirectUri }, now) {
      const response = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri })
      if (!response.ok) return null
      const body = await response.json() as Record<string, unknown>
      const grant = grantOf(body, now)
      // whether a grant includes the scope for writing role connections
      if (!grant || !String(body.scope ?? '').split(' ').includes('role_connections.write')) return null
      const user = await fetchImpl(`${API}/users/@me`, { headers: { authorization: `Bearer ${grant.accessToken}`, accept: 'application/json' } })
      if (!user.ok) return null
      const { id } = await user.json() as { id?: unknown }
      return typeof id === 'string' && /^\d{1,20}$/.test(id) ? { grant, userId: id } : null
    },
    async refresh(refreshToken, now) {
      const response = await token({ grant_type: 'refresh_token', refresh_token: refreshToken })
      if (response.ok) return grantOf(await response.json() as Record<string, unknown>, now)
      const body = await response.json().catch(() => null) as { error?: string } | null
      return response.status === 400 && body?.error === 'invalid_grant' ? 'revoked' : null
    },
    async push(accessToken, connection) {
      const response = await fetchImpl(`${API}/users/@me/applications/${clientId}/role-connection`, { method: 'PUT',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ platform_name: connection.platformName, platform_username: connection.platformUsername,
          metadata: connection.metadata }) })
      if (response.ok) return 'ok'
      if (response.status === 401) return 'expired'
      if (response.status === 429) return 'limited'
      console.error('discord role connection', response.status, await response.text().catch(() => ''))
      return 'failed'
    },
    async registerMetadata(records) {
      if (!env.DISCORD_BOT_TOKEN) throw new Error('DISCORD_BOT_TOKEN is not set')
      const response = await fetchImpl(`${API}/applications/${clientId}/role-connections/metadata`, { method: 'PUT',
        headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(records) })
      if (!response.ok) throw new Error(`discord refused the metadata: ${response.status} ${await response.text().catch(() => '')}`)
      return await response.json() as MetadataRecord[]
    },
  }
}
