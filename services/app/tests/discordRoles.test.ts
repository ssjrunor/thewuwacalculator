/*
  Author: Runor Ewhro
  description: checks discord linked roles through the real routes and sql with a fake discord api: connecting, tiers,
               due marks, token refresh and revocation, and one login per provider.
*/

import { describe, expect, it } from 'vitest'
import type { OAuthProvider } from '../src/platform/auth/oauth.ts'
import type { DiscordApi, RoleConnection } from '../src/platform/clients/discord.ts'
import { discordApi } from '../src/platform/clients/discord.ts'
import { syncRoles } from '../src/platform/features/discord/roles.ts'
import { METADATA, tierOf, TIERS } from '../src/leaderboard/features/register.ts'
import { API_PREFIX } from '../src/platform/http/router.ts'
import { A, APP, B, call, claimSession, env, placeScored, seedPlayer, setUpAccountHarness, signIn } from './accountHarness.ts'

setUpAccountHarness()

const WEEK_MS = 7 * 86_400_000

// a fake discord that approves any code (the code names the person), counts its calls, and refuses the access tokens
// in `refused` and the refresh tokens in `revoked`
function fakeDiscord() {
  let serial = 0
  const pushes: Array<{ token: string; connection: RoleConnection }> = []
  const refreshes: string[] = []
  const refused = new Set<string>()
  const revoked = new Set<string>()
  const grant = (now: number) => ({ accessToken: `access-${++serial}`, refreshToken: `refresh-${serial}`, expiresAt: now + WEEK_MS })
  const api: DiscordApi = {
    authorizeUrl: ({ state, redirectUri }) => `https://discord.test/roles?state=${state}&redirect=${encodeURIComponent(redirectUri)}`,
    exchange: async ({ code }, now) => code !== 'bad' ? { userId: `person-${code}`, grant: grant(now) } : null,
    refresh: async (token, now) => {
      refreshes.push(token)
      return revoked.has(token) ? 'revoked' : grant(now)
    },
    push: async (token, connection) => {
      if (refused.has(token)) return 'expired'
      pushes.push({ token, connection })
      return 'ok'
    },
    registerMetadata: async (records) => records,
  }
  return { api, pushes, refreshes, refused, revoked }
}

// connect `person` through the routes; returns the address the callback redirected to
async function connect(discord: DiscordApi, person: string): Promise<string> {
  const start = await call('GET', '/discord/roles/connect', { services: { discord } })
  expect(start.status).toBe(302)
  const location = new URL(start.headers.get('location')!)
  expect(location.searchParams.get('redirect')).toBe(`${APP}${API_PREFIX}/discord/roles/callback`)
  const back = await call('GET', `/discord/roles/callback?code=${person}&state=${location.searchParams.get('state')}`, { services: { discord } })
  expect(back.status).toBe(302)
  return back.headers.get('location')!
}

const rowOf = (discordId: string) => env.DB.sqlite.prepare('SELECT * FROM discord_roles WHERE discord_id = ?').get(discordId) as
  { access_token: string; refresh_token: string; expires_at: number; tier: number | null; due: number } | undefined

// an account signed in with discord as `person`, with `uid`
async function accountWith(person: string, uid: string): Promise<string> {
  return (await signIn(person, await claimSession(uid))).cookie!
}

describe('discord tiers', () => {
  it('starts SOLON?! at 150 and SON?! at 140', () => {
    expect(TIERS.map((step) => [step.grade, step.min])).toEqual([['SOLON?!', 150], ['SON?!', 140]])
    expect([tierOf(null), tierOf(139.9999), tierOf(140), tierOf(149.9999), tierOf(150), tierOf(201)]).toEqual([0, 0, 1, 1, 2, 2])
  })
})

describe('discord connect', () => {
  it('requests both discord scopes with the space as %20 and without a pkce challenge', () => {
    const url = discordApi({ DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 's' })
      .authorizeUrl({ state: 'st', redirectUri: `${APP}${API_PREFIX}/discord/roles/callback` })
    expect(url).toContain('scope=identify%20role_connections.write')
    expect(url).not.toContain('+')
    expect(url).not.toContain('code_challenge')
    expect(new URL(url).searchParams.get('scope')).toBe('identify role_connections.write')
  })

  it('stores sealed tokens and pushes the tier of the best listed build across the account', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 152)
    const cookie = await accountWith('ana', A)
    await signIn('ana', await claimSession(B))
    expect(cookie).toBeTruthy()
    const discord = fakeDiscord()
    expect(await connect(discord.api, 'ana')).toBe(`${APP}/leaderboard?discord=solon`)
    expect(discord.pushes).toHaveLength(1)
    expect(discord.pushes[0].connection).toMatchObject({ platformName: 'thewuwacalculator', metadata: { tier: '2' } })
    expect(discord.pushes[0].connection.platformUsername).toBeTruthy()
    const row = rowOf('person-ana')!
    expect(row).toMatchObject({ tier: 2, due: 0 })
    expect(row.access_token).not.toContain('access-')
    expect(row.refresh_token).not.toContain('refresh-')
  })

  it('pushes tier 0 for a discord id without an account, and reports a cancelled or refused connect', async () => {
    const discord = fakeDiscord()
    expect(await connect(discord.api, 'nobody')).toBe(`${APP}/leaderboard?discord=no_account`)
    expect(discord.pushes.map((push) => push.connection.metadata)).toEqual([{ tier: '0' }])
    expect(await connect(discord.api, 'bad')).toBe(`${APP}/leaderboard?discord=failed`)
    const start = await call('GET', '/discord/roles/connect', { services: { discord: discord.api } })
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    const denied = await call('GET', `/discord/roles/callback?error=access_denied&state=${state}`, { services: { discord: discord.api } })
    expect(denied.headers.get('location')).toBe(`${APP}/leaderboard?discord=denied`)
    const again = await call('GET', '/discord/roles/connect', { services: { discord: discord.api } })
    const scoped = new URL(again.headers.get('location')!).searchParams.get('state')
    const invalid = await call('GET', `/discord/roles/callback?error=invalid_scope&state=${scoped}`, { services: { discord: discord.api } })
    expect(invalid.headers.get('location')).toBe(`${APP}/leaderboard?discord=failed`)
  })

  it('refuses a sign-in state at the connect callback', async () => {
    const start = await call('GET', '/auth/oauth/discord/start')
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    const back = await call('GET', `/discord/roles/callback?code=ana&state=${state}`, { services: { discord: fakeDiscord().api } })
    expect(back.headers.get('location')).toBe(`${APP}/leaderboard?discord=failed`)
  })
})

describe('discord sync', () => {
  it('marks a row due after a better build, and pushes only a changed tier', async () => {
    await seedPlayer(A, 'Alpha', 145)
    await accountWith('ana', A)
    const discord = fakeDiscord()
    expect(await connect(discord.api, 'ana')).toBe(`${APP}/leaderboard?discord=son`)
    // without a change, the pass checks the row and pushes nothing
    expect(await syncRoles(env, Date.now(), { api: discord.api, staleBefore: Date.now() + 1 })).toMatchObject({ checked: 1, pushed: 0 })
    await placeScored(A, 160)
    expect(rowOf('person-ana')!.due).toBe(1)
    expect(await syncRoles(env, Date.now(), { api: discord.api })).toMatchObject({ checked: 1, pushed: 1 })
    expect(discord.pushes.at(-1)!.connection.metadata).toEqual({ tier: '2' })
    expect(rowOf('person-ana')).toMatchObject({ tier: 2, due: 0 })
  })

  it('pushes tier 0 when the uid is unlinked or the account is suspended or deleted', async () => {
    await seedPlayer(A, 'Alpha', 155)
    const cookie = await accountWith('ana', A)
    const discord = fakeDiscord()
    await connect(discord.api, 'ana')
    const accountId = (await call('GET', '/me', { cookie })).body.account.id as string

    await call('DELETE', `/account/uids/${A}`, { cookie })
    expect(rowOf('person-ana')!.due).toBe(1)
    await syncRoles(env, Date.now(), { api: discord.api })
    expect(discord.pushes.at(-1)!.connection.metadata).toEqual({ tier: '0' })

    // linked again, then suspended
    await signIn('ana', await claimSession(A))
    await syncRoles(env, Date.now(), { api: discord.api })
    expect(rowOf('person-ana')!.tier).toBe(2)
    expect((await call('POST', '/admin/sanctions', { admin: true, body: { subjectKind: 'account', subjectId: accountId, kind: 'suspend',
      reason: 'test', days: 1 } })).status).toBe(201)
    await syncRoles(env, Date.now(), { api: discord.api, staleBefore: Date.now() + 1 })
    expect(rowOf('person-ana')!.tier).toBe(0)
  })

  it('pushes tier 0 after the account is deleted', async () => {
    await seedPlayer(A, 'Alpha', 155)
    const cookie = await accountWith('ana', A)
    const discord = fakeDiscord()
    await connect(discord.api, 'ana')
    expect((await call('DELETE', '/account', { cookie })).status).toBe(200)
    expect(rowOf('person-ana')!.due).toBe(1)
    await syncRoles(env, Date.now(), { api: discord.api })
    expect(rowOf('person-ana')).toMatchObject({ tier: 0, due: 0 })
  })

  it('refreshes an expiring or refused access token and deletes the row of a member who removed the app', async () => {
    await seedPlayer(A, 'Alpha', 155)
    await accountWith('ana', A)
    const discord = fakeDiscord()
    await connect(discord.api, 'ana')
    const pushed = discord.pushes.length

    // expiring tokens are refreshed before the push, and the new pair is stored
    env.DB.sqlite.prepare('UPDATE discord_roles SET expires_at = ?, tier = 0, due = 1').run(Date.now())
    await syncRoles(env, Date.now(), { api: discord.api })
    expect(discord.refreshes).toEqual(['refresh-1'])
    expect(discord.pushes.at(-1)!.token).toBe('access-2')
    expect(rowOf('person-ana')!.expires_at).toBeGreaterThan(Date.now() + WEEK_MS / 2)

    // refused tokens are refreshed once, then pushed again
    discord.refused.add('access-2')
    env.DB.sqlite.prepare('UPDATE discord_roles SET tier = 0, due = 1').run()
    await syncRoles(env, Date.now(), { api: discord.api })
    expect(discord.refreshes).toEqual(['refresh-1', 'refresh-2'])
    expect(discord.pushes.at(-1)!.token).toBe('access-3')
    expect(discord.pushes.length).toBe(pushed + 2)

    // a revoked grant deletes the row
    discord.refused.add('access-3')
    discord.revoked.add('refresh-3')
    env.DB.sqlite.prepare('UPDATE discord_roles SET tier = 0, due = 1').run()
    expect(await syncRoles(env, Date.now(), { api: discord.api })).toMatchObject({ dropped: 1 })
    expect(rowOf('person-ana')).toBeUndefined()
  })

  it('refreshes the tokens of an unchanged row near expiry and deletes the row when the refresh is refused', async () => {
    const discord = fakeDiscord()
    await connect(discord.api, 'nobody')
    const soon = () => env.DB.sqlite.prepare('UPDATE discord_roles SET expires_at = ?').run(Date.now() + 3_600_000)
    soon()
    expect(await syncRoles(env, Date.now(), { api: discord.api, staleBefore: Date.now() + 1 })).toMatchObject({ pushed: 0, renewed: 1 })
    expect(discord.refreshes).toEqual(['refresh-1'])
    expect(discord.pushes).toHaveLength(1)
    soon()
    discord.revoked.add('refresh-2')
    expect(await syncRoles(env, Date.now(), { api: discord.api, staleBefore: Date.now() + 1 })).toMatchObject({ dropped: 1 })
    expect(rowOf('person-nobody')).toBeUndefined()
  })

  it('reports the status, registers the metadata and runs a pass from the staff routes', async () => {
    const discord = fakeDiscord()
    await connect(discord.api, 'nobody')
    const services = { discord: discord.api }
    expect((await call('GET', '/admin/discord', { devAdmin: true })).body).toMatchObject({ links: 1, due: 0, tiers: { 0: 1 } })
    expect((await call('PUT', '/admin/discord/metadata', { devAdmin: true, body: {}, services })).body.records).toEqual(METADATA)
    expect((await call('POST', '/admin/discord/sync', { devAdmin: true, body: { all: true }, services })).body).toMatchObject({ checked: 1, pushed: 0 })
    const ana = await signIn('ana')
    expect((await call('GET', '/admin/discord', { cookie: ana.cookie! })).status).toBe(403)
  })
})

describe('sign-in methods', () => {
  // a google provider that approves any code
  const google: OAuthProvider = {
    authorizeUrl: ({ state }) => `https://google.test/authorize?state=${state}`,
    identify: async ({ code }) => ({ subject: `google-${code}`, profile: null }),
  }

  it('adds a second provider to an account and refuses a second login of the same provider', async () => {
    const { cookie } = await signIn('ana')
    const start = await call('GET', '/auth/oauth/google/start', { cookie: cookie!, services: { oauth: { google } } })
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    await call('GET', `/auth/oauth/google/callback?code=ana&state=${state}`, { cookie: cookie!, services: { oauth: { google } } })
    expect((await call('GET', '/me', { cookie: cookie! })).body.account.logins.map((login: { provider: string }) => login.provider).sort())
      .toEqual(['discord', 'google'])

    const again = await call('GET', '/auth/oauth/discord/start', { cookie: cookie! })
    const second = new URL(again.headers.get('location')!).searchParams.get('state')
    const back = await call('GET', `/auth/oauth/discord/callback?code=bea&state=${second}`, { cookie: cookie! })
    expect(back.headers.get('location')).toBe(`${APP}/leaderboard?signin=duplicate`)
    expect((await call('GET', '/me', { cookie: cookie! })).body.account.logins).toHaveLength(2)
    expect(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM account_logins WHERE subject = 'person-bea'").get()).toEqual({ n: 0 })
  })

  it('rejects a second login of one provider on an account in the database', async () => {
    const { cookie } = await signIn('ana')
    const accountId = (await call('GET', '/me', { cookie: cookie! })).body.account.id
    expect(() => env.DB.sqlite.prepare(`INSERT INTO account_logins (provider, subject, account_id, created_at, last_used_at)
      VALUES ('discord', 'person-bea', ?, 1, 1)`).run(accountId)).toThrow()
  })
})
