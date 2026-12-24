/*
  Author: Runor Ewhro
  description: checks the profiles index (GET /profiles) through the real routes and sql: its entries, four orders,
               filters, and the build counts written by the player_boards triggers.
*/

import { describe, expect, it } from 'vitest'
import { boardOf } from '../src/leaderboard/shared/stubs.ts'
import { A, B, C, accountOf, call, claimSession, env, placeScored, seedPlayer, setUpAccountHarness, settle, signIn, buildOf, takeCells } from './accountHarness.ts'

setUpAccountHarness()

type Row = { uid: string | null; buildId: string; name: string | null; region: string | null; builds: number; resonators: string[] }
const list = async (query = '') => {
  const response = await call('GET', `/profiles${query}`)
  expect(response.status).toBe(200)
  return response.body as { total: number; offset: number; rows: Row[] }
}
const names = async (query = '') => (await list(query)).rows.map((row) => row.name)
const seen = (uid: string, first: number, last: number) =>
  env.DB.sqlite.prepare('UPDATE players SET first_seen_at = ?, last_seen_at = ? WHERE uid = ?').run(first, last, uid)

describe('profiles index', () => {
  it('lists uids with a listed build, in each order and its reverse', async () => {
    await seedPlayer(A, 'alpha', 120)
    await seedPlayer(A, 'alpha', 121)
    await seedPlayer(B, 'Beta', 110)
    await seedPlayer(C, 'carol', 100)
    seen(A, 30, 40)
    seen(B, 10, 60)
    seen(C, 20, 50)

    const all = await list()
    expect(all.total).toBe(3)
    // last upload, newest first by default
    expect(all.rows.map((row) => row.name)).toEqual(['Beta', 'carol', 'alpha'])
    expect(all.rows[2]).toMatchObject({ uid: A, region: '5', builds: 2, resonators: ['1108'] })
    expect(await names('?reverse=1')).toEqual(['alpha', 'carol', 'Beta'])
    // profile age, oldest first
    expect(await names('?sort=age')).toEqual(['Beta', 'carol', 'alpha'])
    expect(await names('?sort=builds')).toEqual(['alpha', 'Beta', 'carol'])
    // names compare without case
    expect(await names('?sort=name')).toEqual(['alpha', 'Beta', 'carol'])
    expect(await names('?sort=name&reverse=1')).toEqual(['carol', 'Beta', 'alpha'])

    const paged = await list('?sort=name&offset=1&limit=1')
    expect(paged).toMatchObject({ total: 3, offset: 1 })
    expect(paged.rows.map((row) => row.name)).toEqual(['Beta'])
    expect((await call('GET', '/profiles?sort=best')).status).toBe(400)
    expect((await call('GET', '/boards')).body.profiles).toBe(3)
  })

  it('searches names and uid prefixes, excluding hidden and anonymous uids', async () => {
    await seedPlayer(A, 'alpha', 120)
    await seedPlayer(B, 'Beta', 110, { hide: true })
    await seedPlayer(C, 'carol', 100)

    // a hidden uid is listed without its uid or server and is reached through its build
    const hidden = (await list()).rows.find((row) => row.name === 'Beta')
    expect(hidden).toMatchObject({ uid: null, region: null, buildId: buildOf(B) })
    expect(await names('?q=AR')).toEqual(['carol'])
    expect(await names(`?q=${A.slice(0, 7)}`)).toEqual(expect.arrayContaining(['alpha', 'carol']))
    // a search by digits and a server filter both omit a hidden uid
    expect(await names(`?q=${B}`)).toEqual([])
    expect((await list('?region=5')).total).toBe(2)
    expect((await list('?region=6')).total).toBe(0)
    expect(await names('?q=50%25')).toEqual([])

    env.DB.sqlite.prepare('UPDATE players SET anonymous = 1 WHERE uid = ?').run(C)
    expect(await names('?sort=name')).toEqual(['alpha', 'Beta'])
  })

  it('searches the handle of the account a uid is linked to', async () => {
    await seedPlayer(A, 'alpha', 120)
    await seedPlayer(C, 'carol', 100)
    const { cookie } = await signIn('ssj', await claimSession(A))
    const account = await accountOf(cookie!)
    env.DB.sqlite.prepare('DELETE FROM account_slugs WHERE account_id = ?').run(account)
    env.DB.sqlite.prepare('INSERT INTO account_slugs (slug, account_id, until) VALUES (?, ?, NULL)').run('ssj-runor', account)

    expect(await names('?q=ssj-runor')).toEqual(['alpha'])
    // the query is converted into a slug first, removing case, spaces and an @
    expect(await names(`?q=${encodeURIComponent('@SSJ Runor')}`)).toEqual(['alpha'])
    expect(await names('?q=runor')).toEqual(['alpha'])
    // an earlier handle has no match
    env.DB.sqlite.prepare('UPDATE account_slugs SET until = 1 WHERE account_id = ?').run(account)
    expect(await names('?q=runor')).toEqual([])
  })

  it('lists a uid with only unscored builds, and shows them on its profile', async () => {
    env.DB.sqlite.prepare(`INSERT INTO players (uid, region, last_name, first_seen_at, last_seen_at) VALUES (?, '5', 'alpha', 1, 1)`).run(A)
    const scoring = await placeScored(A, null)
    expect((await list()).rows).toMatchObject([{ uid: A, buildId: scoring }])
    const profile = async () => (await call('GET', `/players/${A}`)).body.builds as Array<{ buildId: string; rank: number | null; scoring: boolean }>
    expect(await profile()).toMatchObject([{ buildId: scoring, rank: null, scoring: true }])
    // every cell returns unsupported: the build shows without a score or rank
    for (const message of takeCells()) {
      await boardOf(env, message.res).recordScores(message.res, [{ rs: message.rs, local: message.local, gen: message.gen, cell: message.cell,
        status: 'unsupported' as const, score: null, damage: null, dpr: null, flags: 0, reason: 'no team', weapon: null, stats: null, detail: null }])
    }
    await settle()
    expect(await profile()).toMatchObject([{ buildId: scoring, rank: null, score: null }])
    expect((await list()).total).toBe(1)
    // a build hidden by its owner is absent from the profile and the index
    const local = Number(scoring.slice(scoring.lastIndexOf('-') + 1))
    await boardOf(env, 1108).setOwnerHidden(1108, local, Number(A), true)
    await settle()
    expect(await profile()).toEqual([])
    expect((await list()).total).toBe(0)
  })

  it('removes a uid without listed builds', async () => {
    await seedPlayer(A, 'alpha', 120)
    expect((await list()).total).toBe(1)
    env.DB.sqlite.prepare('DELETE FROM player_boards WHERE uid = ?').run(A)
    expect(env.DB.sqlite.prepare('SELECT builds, listed_boards FROM players WHERE uid = ?').get(A)).toEqual({ builds: 0, listed_boards: 0 })
    expect((await list()).total).toBe(0)
  })
})
