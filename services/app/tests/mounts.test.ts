/*
  Author: Runor Ewhro
  description: checks where routes respond: the app's at /api and /api/lb, the leaderboard's only at /api/lb, and that
               a session cookie under its /api/lb name is read and moved to the current name.
*/

import { describe, expect, it } from 'vitest'
import { A, call, claimSession, setUpAccountHarness } from './accountHarness.ts'

setUpAccountHarness()

describe('mounts', () => {
  it('serves the app at /api and /api/lb, and the leaderboard only at /api/lb', async () => {
    const cookie = await claimSession(A)
    for (const prefix of ['/api', '/api/lb']) {
      expect((await call('GET', '/me', { cookie, prefix })).body.uids).toMatchObject([{ uid: A }])
      expect((await call('GET', '/status', { prefix })).status).toBe(200)
      expect((await call('GET', '/healthz', { prefix })).status).toBe(200)
    }
    expect((await call('GET', '/boards', { prefix: '/api' })).status).toBe(404)
  })

  it('reads a session under its /api/lb cookie name and moves it to the current name', async () => {
    const token = (await claimSession(A)).split('=')[1]
    const me = await call('GET', '/me', { cookie: `lb_session=${token}` })
    expect(me.body.uids).toMatchObject([{ uid: A }])
    const set = me.headers.getSetCookie()
    expect(set).toContain('lb_session=; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=0')
    expect(set.find((line) => line.startsWith('twc_session='))).toMatch(new RegExp(`^twc_session=${token}; .*Path=/api;`))
    // with the current cookie present, only the /api/lb one is cleared
    const both = await call('GET', '/me', { cookie: `lb_session=${token}; twc_session=${token}` })
    expect(both.headers.getSetCookie()).toEqual(['lb_session=; HttpOnly; Secure; SameSite=Lax; Path=/api/lb; Max-Age=0'])
    // a request without the /api/lb cookie sets none
    expect((await call('GET', '/me', { cookie: `twc_session=${token}` })).headers.getSetCookie()).toEqual([])
  })
})
