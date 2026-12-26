/*
  Author: Runor Ewhro
  description: checks google sign-in through the real routes: the profile it fills, the drive grant it saves or
               deletes, and the drive tokens the account receives from it.
*/

import { describe, expect, it } from 'vitest'
import { DRIVE_APPDATA_SCOPE, googleProfile, type OAuthProvider } from '../src/platform/auth/oauth.ts'
import type { ApiServices } from '../src/platform/http/router.ts'
import { accountOf, call, cookieOf, env, setUpAccountHarness, signIn } from './accountHarness.ts'

setUpAccountHarness()

const PICTURE = 'https://lh3.googleusercontent.com/a/ACg8ocKpicture1234'

// a fake google that approves any code: `<person>` approves drive, `<person>:nodrive` leaves the box unticked
const fakeGoogle: OAuthProvider = {
  authorizeUrl: ({ state }) => `https://google.test/authorize?state=${state}`,
  identify: async ({ code }) => {
    const [person, choice] = code.split(':')
    return {
      subject: `g-${person}`,
      profile: googleProfile({ sub: `g-${person}`, name: `Google ${person}`, picture: `${PICTURE}=s96-c` }),
      grant: { scopes: ['openid', choice === 'nodrive' ? '' : DRIVE_APPDATA_SCOPE].filter(Boolean), refreshToken: `refresh-${person}` },
    }
  },
}

// google's token endpoint: refreshes `refresh-*` tokens, and refuses `refresh-gone` as a revoked grant
const refreshed: string[] = []
const googleFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
  const refresh = new URLSearchParams(String(init?.body)).get('refresh_token')!
  refreshed.push(refresh)
  if (refresh === 'refresh-gone') return Response.json({ error: 'invalid_grant' }, { status: 400 })
  return Response.json({ access_token: `access-for-${refresh}`, expires_in: 3599, token_type: 'Bearer', scope: DRIVE_APPDATA_SCOPE })
}) as typeof fetch

const services: ApiServices = { oauth: { google: fakeGoogle }, google: googleFetch }

async function googleSignIn(code: string, cookie?: string): Promise<string> {
  const start = await call('GET', '/auth/oauth/google/start?return=/leaderboard/me', { cookie, services })
  const state = new URL(start.headers.get('location')!).searchParams.get('state')!
  const back = await call('GET', `/auth/oauth/google/callback?code=${code}&state=${state}`, { cookie, services })
  expect(back.headers.get('location')).toMatch(/signin=ok$/)
  return cookieOf(back.headers) ?? cookie!
}

const driveToken = (cookie: string) => call('POST', '/account/google/drive', { cookie, services })

const configure = () => Object.assign(env, { GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret' })

describe('google sign-in', () => {
  it('accepts only google picture addresses, resized', () => {
    expect(googleProfile({ sub: '1', name: ' Ana ', picture: `${PICTURE}=s96-c` }))
      .toEqual({ name: 'Ana', avatarUrl: `${PICTURE}=s512-c`, bannerUrl: null, accent: null })
    expect(googleProfile({ sub: '1', picture: 'https://example.test/a/ACg8ocKpicture1234' })?.avatarUrl).toBeNull()
  })

  it('fills an empty profile with the google name and picture', async () => {
    configure()
    const cookie = await googleSignIn('ana')
    const id = await accountOf(cookie)
    expect((await call('GET', '/account/documents/profile', { cookie })).body.body).toMatchObject({ displayName: 'Google ana' })
    const media = env.DB.sqlite.prepare(`SELECT reviewed_by FROM media WHERE account_id = ? AND purpose = 'avatar'`).all(id)
    expect(media).toEqual([{ reviewed_by: 'provider:google' }])
  })

  it('returns drive tokens from an approved drive scope, with the refresh token sealed', async () => {
    configure()
    refreshed.length = 0
    const cookie = await googleSignIn('ana')
    expect((await call('GET', '/me', { cookie })).body.account.drive).toBe(true)
    const stored = env.DB.sqlite.prepare('SELECT refresh_token FROM google_drive').get() as { refresh_token: string }
    expect(stored.refresh_token).not.toContain('refresh-ana')

    const token = await driveToken(cookie)
    expect(token.status).toBe(200)
    expect(token.body).toMatchObject({ access_token: 'access-for-refresh-ana', expires_in: 3599,
      user: { sub: 'g-ana', name: 'Google ana', picture: `${PICTURE}=s512-c` } })
    expect(token.body.user.email).toBeUndefined()
    expect(refreshed).toEqual(['refresh-ana'])
  })

  it('deletes the grant when drive is left unticked, google refuses it, or the google login is removed', async () => {
    configure()
    const cookie = await googleSignIn('ana')
    await googleSignIn('ana:nodrive', cookie)
    expect((await call('GET', '/me', { cookie })).body.account.drive).toBe(false)
    expect((await driveToken(cookie)).status).toBe(404)

    // a grant google refuses to refresh
    const gone = await googleSignIn('gone')
    expect((await driveToken(gone)).status).toBe(404)
    expect((await call('GET', '/me', { cookie: gone })).body.account.drive).toBe(false)

    // an account with discord and google: removing google removes drive
    const both = await googleSignIn('bea', (await signIn('bea')).cookie!)
    expect((await call('GET', '/me', { cookie: both })).body.account.drive).toBe(true)
    expect((await call('DELETE', '/account/logins/google', { cookie: both })).status).toBe(200)
    expect((await call('GET', '/me', { cookie: both })).body.account.drive).toBe(false)
  })

  it('refuses drive tokens to a signed-out browser', async () => {
    expect((await call('POST', '/account/google/drive', { services })).status).toBe(401)
  })
})
