/*
  Author: Runor Ewhro
  description: oauth sign-in (authorization code with pkce): the provider's stable user id is the login subject, and
               the provider's public profile (discord's, google's name and picture) fills an empty account profile.
               google's sign-in also requests drive sync's app data scope, stored as the account's drive grant
               (platform/features/google/accountDrive.ts). a provider is listed when its client id and secret are
               configured.
*/

import { APP_HOME_PATH } from '@app/property'
import type { LoginProvider } from '@app/contract/api'
import type { ProviderProfile } from '../db/accounts.ts'
import type { ApiEnv } from '../../env.ts'
import { HttpError } from '../http/envelope.ts'
import { toBase64Url } from '../shared/codec.ts'
import { sha256, sha256Hex } from '../shared/hash.ts'
import { GOOGLE_TOKEN_URL, tokenRequest, type OAuthClient } from './oauthToken.ts'

export interface OAuthProvider {
  // the provider's approval page
  authorizeUrl(request: { state: string; challenge: string; redirectUri: string }): string
  // the approved user: the provider's stable user id, its public profile when available, and the scopes the user
  // approved with the refresh token, for providers asked for offline access
  identify(request: { code: string; verifier: string; redirectUri: string }): Promise<Identified>
}

export interface Identified {
  subject: string
  profile: ProviderProfile | null
  grant?: { scopes: string[]; refreshToken: string | null }
}

// google's drive scope for drive sync's backups, in the app's own hidden folder (APP_GOOGLE.driveScopes in the app)
export const DRIVE_APPDATA_SCOPE = 'https://www.googleapis.com/auth/drive.appdata'

const DISCORD_CDN = 'https://cdn.discordapp.com'

const snowflake = (value: unknown): value is string => typeof value === 'string' && /^\d{1,20}$/.test(value)

const imageHash = (value: unknown): value is string => typeof value === 'string' && /^(a_)?[0-9a-f]{32}$/.test(value)

// maps discord's /users/@me to a profile, with image urls built from the user id and hashes as fixed-size still pngs
// on discord's cdn

export function discordProfile(user: Record<string, unknown>): ProviderProfile | null {
  if (!snowflake(user.id)) return null
  const name = [user.global_name, user.username].find((value): value is string => typeof value === 'string' && value.trim() !== '')
  const accent = typeof user.accent_color === 'number' && Number.isInteger(user.accent_color) && user.accent_color >= 0
    && user.accent_color <= 0xffffff ? `#${user.accent_color.toString(16).padStart(6, '0')}` : null
  return {
    name: name?.trim() ?? null,
    avatarUrl: imageHash(user.avatar) ? `${DISCORD_CDN}/avatars/${user.id}/${user.avatar}.png?size=512` : null,
    bannerUrl: imageHash(user.banner) ? `${DISCORD_CDN}/banners/${user.id}/${user.banner}.png?size=1024` : null,
    accent,
  }
}

// google's profile picture at 512px square, from the userinfo `picture`; other forms of the address are dropped
const GOOGLE_PICTURE = /^(https:\/\/lh3\.googleusercontent\.com\/a-?\/[A-Za-z0-9_-]{10,200})(=[a-z0-9-]{1,40})?$/

// maps google's openid userinfo (the `profile` scope) to a profile: the name and picture, with no banner or accent

export function googleProfile(user: Record<string, unknown>): ProviderProfile | null {
  if (typeof user.sub !== 'string' || !user.sub) return null
  const name = typeof user.name === 'string' && user.name.trim() !== '' ? user.name.trim() : null
  const picture = typeof user.picture === 'string' ? GOOGLE_PICTURE.exec(user.picture) : null
  return { name, avatarUrl: picture ? `${picture[1]}=s512-c` : null, bannerUrl: null, accent: null }
}

// true for an address discordProfile or googleProfile built; the service fetches provider images from these
// addresses only

export const isProviderImage = (url: string): boolean =>
  /^https:\/\/cdn\.discordapp\.com\/(avatars|banners)\/\d{1,20}\/(a_)?[0-9a-f]{32}\.png\?size=\d{3,4}$/.test(url)
  || /^https:\/\/lh3\.googleusercontent\.com\/a-?\/[A-Za-z0-9_-]{10,200}=s512-c$/.test(url)

// true for a provider image the provider also serves animated (discord's hashes starting a_)
export const isAnimatedProviderImage = (url: string): boolean => url.startsWith(`${DISCORD_CDN}/`) && url.includes('/a_')

// how long a sign-in or connect may take between leaving for the provider and coming back
export const OAUTH_STATE_TTL_MS = 10 * 60_000

interface ClientConfig extends OAuthClient {
  authorize: string
  token: string
  // the user endpoint and the response field with the stable id
  user: { url: string; field: string }
  // reads the public profile from the user endpoint response, for providers that return one
  profile?: (user: Record<string, unknown>) => ProviderProfile | null
  scope: string
  // more approval page parameters; a provider asked for offline access reports its grant
  params?: Record<string, string>
}

function codeFlow(config: ClientConfig, fetchImpl: typeof fetch): OAuthProvider {
  return {
    authorizeUrl({ state, challenge, redirectUri }) {
      const url = new URL(config.authorize)
      url.search = new URLSearchParams({ response_type: 'code', client_id: config.clientId, scope: config.scope, state,
        redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'consent', ...config.params }).toString()
      return url.toString()
    },
    async identify({ code, verifier, redirectUri }) {
      const tokenResponse = await tokenRequest(config.token, config, { grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        code_verifier: verifier }, fetchImpl)
      if (!tokenResponse.ok) throw new HttpError('unauthorized', 'the sign-in was not approved')
      const tokens = await tokenResponse.json() as { access_token?: string; refresh_token?: string; scope?: string }
      const accessToken = tokens.access_token
      if (!accessToken) throw new HttpError('unauthorized', 'the sign-in was not approved')
      const userResponse = await fetchImpl(config.user.url, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } })
      if (!userResponse.ok) throw new HttpError('unauthorized', 'the provider did not say who signed in')
      const user = await userResponse.json() as Record<string, unknown>
      const subject = user[config.user.field]
      if (typeof subject !== 'string' || !subject) throw new HttpError('unauthorized', 'the provider did not say who signed in')
      const grant = config.params?.access_type === 'offline'
        ? { scopes: (tokens.scope ?? '').split(' ').filter(Boolean), refreshToken: tokens.refresh_token || null } : undefined
      return { subject, profile: config.profile?.(user) ?? null, ...(grant ? { grant } : {}) }
    },
  }
}

// the providers configured for this deployment

export function configuredProviders(env: ApiEnv, fetchImpl: typeof fetch = fetch): Partial<Record<LoginProvider, OAuthProvider>> {
  const out: Partial<Record<LoginProvider, OAuthProvider>> = {}
  if (env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) {
    out.discord = codeFlow({ clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET, scope: 'identify',
      authorize: 'https://discord.com/oauth2/authorize', token: 'https://discord.com/api/oauth2/token',
      user: { url: 'https://discord.com/api/users/@me', field: 'id' }, profile: discordProfile }, fetchImpl)
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    // the user can leave the drive scope unticked on google's approval page; earlier grants to the client (drive
    // sync's own connect) are included
    out.google = codeFlow({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, scope: `openid profile ${DRIVE_APPDATA_SCOPE}`,
      params: { access_type: 'offline', include_granted_scopes: 'true' },
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: GOOGLE_TOKEN_URL,
      user: { url: 'https://openidconnect.googleapis.com/v1/userinfo', field: 'sub' }, profile: googleProfile }, fetchImpl)
  }
  return out
}

// a pkce verifier and its S256 challenge

export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = toBase64Url(await sha256(new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

// the app path to open after sign-in: same-origin and relative, else the app's home

export function safeReturn(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || value.length > 512) return APP_HOME_PATH
  return value
}

export const stateHash = (state: string) => sha256Hex(new TextEncoder().encode(state))
