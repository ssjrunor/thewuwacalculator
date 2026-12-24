/*
  Author: Runor Ewhro
  description: anonymous players (rows show only the region, the profile opens
               only for them), through the real routes and sql.
*/

import { describe, expect, it } from 'vitest'
import { A, B, call, claimSession, seedPlayer, signIn, setUpAccountHarness, buildOf } from './accountHarness.ts'

setUpAccountHarness()

type Row = { buildId: string; uid: string | null; name: string | null; region: string | null; anonymous?: boolean }
const rows = async (query = '') => (await call('GET', `/boards/1108${query}`)).body.rows as Row[]
const rowOf = async (buildId: string, query = '') => (await rows(query)).find((row) => row.buildId === buildId)

describe('anonymous players', () => {
  it('shows only the region on rows, and shows the profile only to its owner', async () => {
    const mine = await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 110)
    const cookie = await claimSession(A)
    const me = await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { anonymous: true } })
    expect(me.body.uids).toMatchObject([{ uid: A, anonymous: true, hideUid: false }])

    expect(await rowOf(mine)).toMatchObject({ uid: null, name: null, region: '5', anonymous: true })
    // the server still shows, so a server filter lists them
    expect(await rowOf(mine, '?region=5')).toBeDefined()
    expect((await rowOf(buildOf(B)))).toMatchObject({ uid: B, name: expect.any(String) })

    expect((await call('GET', `/players/${A}`)).status).toBe(404)
    expect((await call('GET', `/builds/${mine}/player`)).status).toBe(404)
    expect((await call('GET', `/players/${A}`, { cookie })).body).toMatchObject({ uid: A, name: expect.any(String), anonymous: true })

    // the build still opens, with nothing that names them
    const detail = (await call('GET', `/builds/${mine}`)).body
    expect(detail).toMatchObject({ uid: null, name: null, anonymous: true })
    expect(detail.snapshot).toMatchObject({ uid: '', name: null })
    expect((await call('GET', `/builds/${mine}`, { cookie })).body).toMatchObject({ uid: A, name: expect.any(String) })

    // no one follows them, by uid or through a build
    const other = (await signIn('bea', await claimSession(B))).cookie!
    expect((await call('PUT', `/follows/players/${mine}`, { cookie: other })).status).toBe(404)
    expect((await call('PUT', `/follows/players/${A}`, { cookie: other })).status).toBe(404)

    // an earlier follow remains and returns nothing while they are anonymous
    await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { anonymous: false } })
    expect((await call('PUT', `/follows/players/${A}`, { cookie: other })).body.players).toHaveLength(1)
    await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { anonymous: true } })
    expect((await call('GET', '/follows', { cookie: other })).body.players).toEqual([])
    expect((await call('GET', '/feed', { cookie: other })).body.rows).toEqual([])
  })

  it('refuses a patch with nothing to change', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const cookie = await claimSession(A)
    expect((await call('PATCH', `/players/me/uids/${A}`, { cookie, body: {} })).status).toBe(400)
    expect((await call('PATCH', `/players/me/uids/${A}`, { cookie, body: { anonymous: 'yes' } })).status).toBe(400)
    // a session cannot change a uid it does not have
    expect((await call('PATCH', `/players/me/uids/${B}`, { cookie, body: { anonymous: true } })).status).toBe(404)
  })
})
