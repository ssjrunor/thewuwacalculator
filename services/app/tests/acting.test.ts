/*
  Author: Runor Ewhro
  description: checks acting sessions through the real routes: starting behind cloudflare access, serving the owner
               routes, audit entries with the curator, the rank limit, and ending back in the curator's session.
*/

import { describe, expect, it } from 'vitest'
import { A, accountOf, B, C, call, claimSession, cookieOf, env, setUpAccountHarness, signIn } from './accountHarness.ts'

setUpAccountHarness()

const LB = '/api/lb'

// a signed-in account with `uid`, and with `role` when given
async function person(name: string, uid: string, role?: string) {
  const cookie = (await signIn(name, await claimSession(uid))).cookie!
  const id = await accountOf(cookie)
  if (role) await call('POST', `/admin/accounts/${id}/roles`, { admin: true, body: { role, granted: true } })
  return { cookie, id }
}

// start acting: the sealed address, then the page behind access; returns the cookies both set
async function act(curator: string, target: { uid?: string; slug?: string }, { access = true } = {}) {
  const started = await call('POST', '/staff/act', { cookie: curator, body: { ...target, return: '/leaderboard/me' } })
  expect(started.status).toBe(200)
  const entered = await call('GET', (started.body.go as string).slice(LB.length), { cookie: curator, admin: access })
  expect(entered.status).toBe(302)
  const location = entered.headers.get('location')!
  const actCookie = cookieOf(entered.headers)
  return { location, both: actCookie ? `${curator}; ${actCookie}` : curator, actCookie }
}

describe('acting', () => {
  it('never gives a curator the target\'s drive token', async () => {
    const curator = await person('cura', A, 'curator')
    const bea = await person('bea', B)
    env.DB.sqlite.prepare(`INSERT INTO google_drive (account_id, subject, refresh_token, granted_at) VALUES (?, 'g-bea', 'sealed', 1)`).run(bea.id)
    const { both } = await act(curator.cookie, { uid: B })
    expect((await call('POST', '/account/google/drive', { cookie: both })).status).toBe(400)
  })

  it('serves the target\'s routes to a curator, records the curator in the audit log, and ends in the curator\'s session', async () => {
    const curator = await person('cura', A, 'curator')
    const bea = await person('bea', B)
    const { location, both } = await act(curator.cookie, { uid: B })
    expect(location).toMatch(/\/leaderboard\/me\?act=on$/)

    const me = (await call('GET', '/me', { cookie: both })).body
    expect(me.account.id).toBe(bea.id)
    expect(me.acting).toMatchObject({ by: curator.id })
    expect(me.uids.map((row: { uid: string }) => row.uid)).toEqual([B])

    expect((await call('PUT', '/players/me/documents/profile', { cookie: both, body: { bio: 'set by staff' } })).status).toBe(200)
    const write = env.DB.sqlite.prepare(`SELECT actor_kind, actor_id, data FROM audit_log WHERE action = 'document.write' ORDER BY at DESC LIMIT 1`)
      .get() as { actor_kind: string; actor_id: string; data: string }
    expect(write.actor_id).not.toBe(curator.id)
    expect(JSON.parse(write.data)).toMatchObject({ actedBy: curator.id })

    // the curator's staff permissions are unchanged while acting
    expect((await call('GET', '/staff/roles', { cookie: both })).status).toBe(200)
    // a sign-in while acting is refused
    expect((await call('GET', '/auth/oauth/discord/start?return=/leaderboard', { cookie: both })).body.error.code).toBe('bad_request')

    // signing out while acting only ends the acting session
    const out = await call('POST', '/auth/logout', { cookie: both })
    expect(out.headers.get('set-cookie')).toMatch(/^twc_act=;/)
    expect((await call('GET', '/me', { cookie: both })).body.account.id).toBe(curator.id)
    expect((await call('GET', '/me', { cookie: bea.cookie })).body.account.actedOn).toMatchObject({ count: 1 })
  })

  it('acts as a uid without an account, without claiming it', async () => {
    const curator = await person('cura2', A, 'curator')
    await claimSession(C)
    const { both } = await act(curator.cookie, { uid: C })
    const me = (await call('GET', '/me', { cookie: both })).body
    expect(me.account).toBeNull()
    expect(me.uids).toMatchObject([{ uid: C, linked: false }])
    expect((await call('PATCH', `/players/me/uids/${C}`, { cookie: both, body: { hideUid: true } })).status).toBe(200)
    // the end route restores the curator's own session
    const end = await call('POST', '/auth/act/end', { cookie: both })
    expect(end.headers.get('set-cookie')).toMatch(/^twc_act=;/)
    expect((await call('GET', '/me', { cookie: both })).body.acting).toBeUndefined()
  })

  it('requires access, the curator\'s own session, and a rank above the target', async () => {
    const curator = await person('cura3', A, 'curator')
    const exec = await person('exe', B, 'exec')
    // the page refuses without access and returns to the app
    const blocked = await act(curator.cookie, { uid: B }, { access: false })
    expect(blocked.location).toMatch(/act=forbidden$/)
    expect(blocked.actCookie).toBeNull()

    // the acting cookie without the curator's session is signed out
    const { actCookie } = await act(curator.cookie, { uid: B })
    expect((await call('GET', '/me', { cookie: actCookie! })).status).toBe(401)

    // execs cannot act, and curators cannot act as curators
    expect((await call('POST', '/staff/act', { cookie: exec.cookie, body: { uid: C } })).status).toBe(403)
    const other = await person('cura4', C, 'curator')
    expect((await call('POST', '/staff/act', { cookie: curator.cookie, body: { uid: C } })).body.error.code).toBe('forbidden')
    expect(other.id).not.toBe(curator.id)
  })
})
