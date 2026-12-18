/*
  Author: Runor Ewhro
  description: checks account profile addresses (/leaderboard/p/<slug>) and the version of names and looks, through
               the real routes and sql.
*/

import { describe, expect, it } from 'vitest'
import { slugOf } from '@lb/contract/people'
import { A, B, C, call, claimSession, env, seedPlayer, signIn, setUpAccountHarness, buildOf } from './accountHarness.ts'

setUpAccountHarness()

const slugNow = (cookie: string) => call('GET', '/me', { cookie }).then((me) => me.body.account.slug as string)
// a profile with this display name, or without one, which shows the in-game name
const rename = (cookie: string, displayName: string | null) =>
  call('PUT', '/players/me/documents/profile', { cookie, body: displayName == null ? {} : { displayName } })
const person = async (name: string, uid: string) => {
  const cookie = (await signIn(name, await claimSession(uid))).cookie!
  await rename(cookie, null)
  return cookie
}

describe('account addresses', () => {
  it('builds the slug from the display name filled in at sign-in', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const cookie = (await signIn('ana', await claimSession(A))).cookie!
    const shown = (await call('GET', `/players/${A}`)).body.profile.displayName as string
    expect(await slugNow(cookie)).toBe(slugOf(shown))
  })

  it('returns an account by its name, with its publicly visible uids', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 110)
    const cookie = await person('ana', A)
    await signIn('ana', await claimSession(B))
    expect(await slugNow(cookie)).toBe('alpha')

    const profile = await call('GET', '/people/alpha')
    expect(profile.status).toBe(200)
    expect(profile.body).toMatchObject({ uid: A, name: 'Alpha', slug: 'alpha' })
    expect(profile.body.builds.map((b: { buildId: string }) => b.buildId).sort()).toEqual([buildOf(A), buildOf(B)].sort())
    // any case matches, the uid page includes it, and an unused slug returns not found
    expect((await call('GET', '/people/ALPHA')).body.slug).toBe('alpha')
    expect((await call('GET', `/players/${B}`)).body.slug).toBe('alpha')
    expect((await call('GET', '/people/nobody')).status).toBe(404)
    // the owner's own profile includes it, for its copied link
    expect((await call('GET', '/players/me/profile', { cookie })).body.slug).toBe('alpha')
    // board rows include it, for links to the profile
    const rows = (await call('GET', '/boards/1108')).body.rows as Array<{ buildId: string; slug?: string }>
    expect(rows.find((row) => row.buildId === buildOf(A))?.slug).toBe('alpha')
  })

  it('appends a number when another account has the name', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(C, 'Gamma', 100)
    const ana = await person('ana', A)
    const bea = await person('bea', C)
    expect(await slugNow(ana)).toBe('alpha')
    await rename(bea, 'Alpha')
    expect(await slugNow(bea)).toBe('alpha-2')
    expect((await call('GET', '/people/alpha-2')).body).toMatchObject({ uid: C })
    expect((await call('GET', '/people/alpha')).body).toMatchObject({ uid: A })
  })

  it('updates the slug after a rename, and redirects the old one for 30 days', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(C, 'Gamma', 100)
    const ana = await person('ana', A)
    const bea = await person('bea', C)
    expect(await slugNow(ana)).toBe('alpha')
    await rename(ana, 'Ana Plays')
    expect(await slugNow(ana)).toBe('ana-plays')
    // the old slug returns ana's profile with the new one, and another account requesting it gets a number
    expect((await call('GET', '/people/alpha')).body).toMatchObject({ uid: A, slug: 'ana-plays' })
    await rename(bea, 'Alpha')
    expect(await slugNow(bea)).toBe('alpha-2')

    // after its redirect period, the old slug is free for another account
    env.LB.sqlite.prepare(`UPDATE account_slugs SET until = 1 WHERE slug = 'alpha'`).run()
    expect((await call('GET', '/people/alpha')).status).toBe(404)
    await rename(bea, 'Gamma')
    expect(await slugNow(bea)).toBe('gamma')
    await rename(bea, 'Alpha')
    expect(await slugNow(bea)).toBe('alpha')
    // renaming back to a left name restores its old slug
    await rename(ana, 'Alpha Two')
    expect(await slugNow(ana)).toBe('alpha-two')
    await rename(ana, 'Ana Plays')
    expect(await slugNow(ana)).toBe('ana-plays')
  })

  it('assigns an address at sign-in, and at upkeep for an account without one', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const cookie = await person('ana', A)
    const { id } = env.LB.sqlite.prepare(`SELECT account_id AS id FROM account_uids WHERE uid = ?`).get(A) as { id: string }
    expect(env.LB.sqlite.prepare(`SELECT COUNT(*) AS n FROM account_slugs WHERE account_id = ? AND until IS NULL`).get(id)).toEqual({ n: 1 })

    // an account created without signing in (a seeded one) has no address until the upkeep runs
    env.LB.sqlite.prepare(`DELETE FROM account_slugs`).run()
    const { maintain } = await import('../src/features/upkeep/maintain.ts')
    expect((await maintain(env, Date.now())).slugsMade).toBe(1)
    expect(await slugNow(cookie)).toBe('alpha')
    expect((await maintain(env, Date.now())).slugsMade).toBe(0)
  })

  it('deletes the address of a name cleared by staff, without a redirect', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const cookie = await person('ana', A)
    await rename(cookie, 'Rude Name')
    expect(await slugNow(cookie)).toBe('rude-name')
    const { id } = env.LB.sqlite.prepare(`SELECT account_id AS id FROM account_uids WHERE uid = ?`).get(A) as { id: string }
    expect((await call('DELETE', `/admin/documents/profile/${id}`, { admin: true })).status).toBe(200)
    expect(await slugNow(cookie)).toBe('alpha')
    expect((await call('GET', '/people/rude-name')).status).toBe(404)
  })

  it('returns the address with follows and a build\'s detail', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(C, 'Gamma', 100)
    await person('ana', A)
    const bea = await person('bea', C)
    const followed = await call('PUT', `/follows/players/${A}`, { cookie: bea })
    expect(followed.body.players[0]).toMatchObject({ uid: A, slug: 'alpha' })
    expect((await call('GET', `/builds/${buildOf(A)}`)).body).toMatchObject({ uid: A, slug: 'alpha' })
  })

  it('does not build a slug from an anonymous uid\'s name', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 110)
    const cookie = await person('ana', A)
    await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { anonymous: true } })
    expect(await slugNow(cookie)).toBe('player')
    await signIn('ana', await claimSession(B))
    expect(await slugNow(cookie)).toBe('beta')
    expect((await call('GET', '/people/beta')).body).toMatchObject({ uid: B })
    expect((await call('GET', '/people/beta')).body.builds.map((b: { buildId: string }) => b.buildId)).toEqual([buildOf(B)])
  })
})

describe('names and looks', () => {
  const people = async () => (await call('GET', '/pulse')).body.people as string

  it('changes the pulse\'s people version with a profile, a name, a hidden uid and a reviewed image', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const cookie = (await signIn('ana', await claimSession(A))).cookie!
    let last = await people()
    const moved = async () => { const now = await people(); expect(now).not.toBe(last); last = now }
    await rename(cookie, 'Someone')
    await moved()
    // saving the same profile again changes nothing
    await rename(cookie, 'Someone')
    expect(await people()).toBe(last)
    env.LB.sqlite.prepare('UPDATE players SET last_name = ? WHERE uid = ?').run('Alpha Two', A)
    await moved()
    expect((await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { hideUid: true } })).status).toBe(200)
    await moved()
    const account = env.LB.sqlite.prepare('SELECT account_id FROM account_uids WHERE uid = ?').get(A) as { account_id: string }
    env.LB.sqlite.prepare(`INSERT INTO media (id, account_id, purpose, r2_key, content_type, byte_size, sha256, status, created_at)
      VALUES ('m1', ?, 'avatar', 'k', 'image/png', 1, 'h', 'pending', 0)`).run(account.account_id)
    expect(await people()).toBe(last)
    env.LB.sqlite.prepare(`UPDATE media SET status = 'approved' WHERE id = 'm1'`).run()
    await moved()
  })
})
