/*
  Author: Runor Ewhro
  description: a card uploaded as an image, through the real routes, ingest and
               board: its build is scored and open only to its owner and staff,
               and is public and ranked once the card's kuro link is sent or staff
               confirm it.
*/

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import type { CardReadResult } from '@lb/contract/read'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { CardReader } from '../src/api/read/dispatch.ts'
import { ingestCard } from '../src/api/read/ingest.ts'
import { nodeSql } from '../src/board/sql.ts'
import { RegistryStore } from '../src/cards/registry.ts'
import { A, B, boardIds, call, claimSession, env, pngOf, SCENARIO, scoreQueued, seedPlayer, setUpAccountHarness, settle } from './accountHarness'

setUpAccountHarness()

const NAME = '81f231791761f1a9d169850c220bd16c7bbf1c7c'
const DRAWN = Date.parse('Sun, 01 Nov 2026 21:18:14 GMT')
// whether kuro has the card
let onKuro = false
beforeAll(() => {
  const harnessFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith(`https://${env.KURO_CARD_HOST}/`)) return harnessFetch(input, init)
    return onKuro ? new Response(pngOf(1920, 1080), { headers: { 'last-modified': new Date(DRAWN).toUTCString() } }) : new Response(null, { status: 404 })
  })
})

const echo = (slot: number, id: string) => ({ slot, id, set: 0, mainEcho: slot === 0,
  main: { primary: { key: 'critDmg', value: 44 }, secondary: { key: 'atkFlat', value: 150 } }, substats: { critRate: 7.5 } })

const snapshotOf = (name: string, echoes: string[], skill = 10): BuildSnapshot => ({ v: 1, gameVer: 'test', uid: A, name,
  resonator: { id: '1108', level: 90, sequence: 0, skillLevels: { normalAttack: skill } }, weapon: { id: '21020086', level: 90 },
  echoes: echoes.map((id, slot) => echo(slot, id)) })

const readerOf = (snapshot: BuildSnapshot): CardReader => async () => ({ outcome: 'ok', parserVer: 'p1', uid: snapshot.uid,
  resonatorId: snapshot.resonator.id, snapshot, confidence: {} }) as unknown as CardReadResult

// the reader's part: every queued card reads as this build
async function readQueued(snapshot: BuildSnapshot) {
  const outcomes = []
  for (const { cardId } of env.READ_QUEUE.take()) {
    outcomes.push(await ingestCard(env, cardId, { now: Date.now(), reader: readerOf(snapshot) }))
  }
  await settle()
  return outcomes
}

const upload = (image: Uint8Array, name = 'card.png') =>
  call('POST', `/cards/image?name=${encodeURIComponent(name)}`, { raw: image, headers: { 'x-turnstile-token': 'ok' } })
const sendLink = () => call('POST', '/cards', { body: { input: NAME, turnstileToken: 'ok' } })
const profileBuilds = async (cookie?: string) => (await call('GET', cookie ? '/players/me/profile' : `/players/${A}`, { cookie })).body.builds as Array<{ buildId: string; rank: number | null; score: number | null; verified: boolean }>

// an uploaded image read as a build and scored
async function uploadedBuild(snapshot = snapshotOf('Uploaded', ['6000000', '6000001', '6000002'])) {
  const sent = await upload(pngOf(1920, 1080))
  expect(sent.status).toBe(202)
  await readQueued(snapshot)
  await scoreQueued(80)
  const status = (await call('GET', `/cards/${sent.body.cardId}`)).body
  return { cardId: sent.body.cardId as string, buildId: status.buildId as string, status }
}

describe('uploaded cards', () => {
  it('opens an uploaded build only to its owner and staff', async () => {
    onKuro = false
    const { buildId, status } = await uploadedBuild()
    expect(status).toMatchObject({ status: 'scored', active: true, verified: false })
    expect(await boardIds()).toEqual([])
    expect((await call('GET', '/activity')).body.rows).toEqual([])
    expect(await profileBuilds()).toEqual([])
    for (const path of ['', '/player', '/social', `/cells/${encodeURIComponent(SCENARIO)}`]) {
      expect((await call('GET', `/builds/${buildId}${path}`)).status, path).toBe(404)
    }
    expect((await call('POST', '/reports', { body: { buildId, reason: 'other', turnstileToken: 'ok' } })).status).toBe(404)
    const cookie = await claimSession(A)
    const stranger = await claimSession(B)
    expect((await call('GET', `/builds/${buildId}`, { cookie: stranger })).status).toBe(404)
    expect(await profileBuilds(cookie)).toMatchObject([{ buildId, rank: null, score: 80, verified: false }])
    for (const viewer of [{ cookie }, { admin: true }]) {
      const detail = await call('GET', `/builds/${buildId}`, viewer)
      expect(detail.body).toMatchObject({ verified: false, best: { score: 80, rank: null } })
      expect(detail.headers.get('cache-control')).not.toContain('public')
    }
    // the image names no one, and the build is in no public count
    expect((await call('GET', `/players/${A}`)).body.name).toBeNull()
    expect((await call('GET', '/profiles')).body.total).toBe(0)
    expect(env.LB.sqlite.prepare('SELECT builds FROM players WHERE uid = ?').get(A)).toEqual({ builds: 0 })
    expect(env.LB.sqlite.prepare('SELECT standing FROM player_boards WHERE uid = ?').all(A)).toEqual([{ standing: 0 }])
  })

  it('returns the same card for the same image', async () => {
    const { cardId } = await uploadedBuild()
    const again = await upload(pngOf(1920, 1080), 'renamed.png')
    expect(again).toMatchObject({ status: 200, body: { cardId, duplicate: true } })
    expect(env.READ_QUEUE.sent).toEqual([])
  })

  it("ranks an uploaded build when its card's link is sent", async () => {
    const { buildId } = await uploadedBuild()
    onKuro = true
    expect((await sendLink()).status).toBe(202)
    // the same build with its later echoes in another order and another skill level
    await readQueued(snapshotOf('From Kuro', ['6000000', '6000002', '6000001'], 6))
    expect(env.SCORE_QUEUE.sent).toEqual([])
    expect(await boardIds()).toEqual([buildId])
    expect(await profileBuilds()).toMatchObject([{ buildId, rank: 1, verified: true, drawnAt: DRAWN }])
    expect((await call('GET', '/activity')).body.rows).toMatchObject([{ buildId }])
    // the player takes the name on the kuro card, though the image was uploaded after it was drawn
    expect((await call('GET', `/players/${A}`)).body.name).toBe('From Kuro')
  })

  it('leaves a verified build and its player as they are', async () => {
    onKuro = true
    await sendLink()
    await readQueued(snapshotOf('From Kuro', ['6000000', '6000001']))
    await scoreQueued(70)
    const [buildId] = await boardIds()
    await upload(pngOf(1600, 900))
    const [placed] = await readQueued(snapshotOf('Impostor', ['6000000', '6000001']))
    expect(placed).toMatchObject({ kind: 'placed', buildId, placement: { repeated: true } })
    expect(await profileBuilds()).toMatchObject([{ buildId, rank: 1, verified: true, drawnAt: DRAWN }])
    expect((await call('GET', `/players/${A}`)).body.name).toBe('From Kuro')
  })

  it('fetches an image named as a kuro card from kuro', async () => {
    onKuro = true
    const sent = await upload(new Uint8Array([1, 2, 3]), `${NAME} (1).webp`)
    expect(sent.status).toBe(202)
    await readQueued(snapshotOf('From Kuro', ['6000000']))
    await scoreQueued(60)
    expect((await call('GET', `/cards/${sent.body.cardId}`)).body).toMatchObject({ status: 'scored', verified: true })
    expect((await sendLink()).body).toMatchObject({ cardId: sent.body.cardId, duplicate: true })
  })

  it('uses the uploaded image when kuro does not have the named card', async () => {
    onKuro = false
    const sent = await upload(pngOf(1920, 1080), `${NAME}.png`)
    expect(sent.status).toBe(202)
    expect((await call('GET', `/admin/cards/${sent.body.cardId}`, { admin: true })).body).toMatchObject({ source: 'upload', imageKept: true })
  })

  it('refuses images that are not a whole card', async () => {
    for (const image of [new Uint8Array([1, 2, 3]), pngOf(1080, 1920), pngOf(960, 540), pngOf(7680, 4320)]) {
      expect(await upload(image)).toMatchObject({ status: 422, body: { error: { code: 'bad_image' } } })
    }
    expect((await upload(new Uint8Array(4_194_305))).body.error.code).toBe('too_large')
    expect((await call('POST', '/cards/image', { raw: pngOf(1920, 1080) })).body.error.code).toBe('turnstile_failed')
    expect(env.READ_QUEUE.sent).toEqual([])
  })
})

describe('staff verification', () => {
  it('ranks an uploaded build, and takes that back', async () => {
    const { buildId } = await uploadedBuild()
    // a name staff fill in shows once the build is verified
    expect((await call('POST', `/admin/builds/${buildId}/details`, { admin: true, body: { name: 'Filled in' } })).status).toBe(200)
    expect((await call('GET', `/players/${A}`)).body.name).toBeNull()
    const verify = (verified: boolean) => call('POST', `/admin/builds/${buildId}/verified`, { admin: true, body: { verified } })
    expect((await call('POST', `/admin/builds/${buildId}/verified`, { body: { verified: true } })).status).toBeGreaterThanOrEqual(401)
    expect((await verify(true)).status).toBe(200)
    await settle()
    expect(await boardIds()).toEqual([buildId])
    expect((await call('GET', `/players/${A}`)).body.name).toBe('Filled in')
    expect((await call('GET', `/admin/builds/${buildId}/card`, { admin: true })).body).toMatchObject({ source: 'upload', build: { verified: true } })
    expect((await verify(false)).status).toBe(200)
    await settle()
    expect(await boardIds()).toEqual([])
    const actions = env.LB.sqlite.prepare(`SELECT action FROM audit_log WHERE subject_id = ? ORDER BY rowid`).all(buildId).map((row) => (row as { action: string }).action)
    expect(actions).toEqual(['build.edit', 'build.verify', 'build.unverify'])
  })

  it('enters the activity feed when it is verified', async () => {
    const { buildId } = await uploadedBuild()
    // posted after the upload and before the verification
    await new Promise((done) => setTimeout(done, 5))
    const other = await seedPlayer(B, 'Beta', 90, { at: Date.now() })
    await new Promise((done) => setTimeout(done, 5))
    const feed = async () => ((await call('GET', '/activity')).body.rows as Array<{ buildId: string }>).map((row) => row.buildId)
    expect(await feed()).toEqual([other])
    expect((await call('POST', `/admin/builds/${buildId}/verified`, { admin: true, body: { verified: true } })).status).toBe(200)
    await settle()
    expect(await feed()).toEqual([buildId, other])
  })

  it('shows the rank an unverified build would take', async () => {
    onKuro = false
    await seedPlayer(B, 'Beta', 90)
    const { buildId } = await uploadedBuild()
    const cookie = await claimSession(A)
    expect(await profileBuilds(cookie)).toMatchObject([{ buildId, rank: null, wouldRank: 2, total: 1 }])
    expect((await call('GET', '/admin/builds/unverified', { admin: true })).body.builds).toMatchObject([{ buildId, wouldRank: 2, total: 1 }])
    expect((await call('POST', `/admin/builds/${buildId}/verified`, { admin: true, body: { verified: true } })).status).toBe(200)
    await settle()
    const [verified] = await profileBuilds(cookie)
    expect(verified).toMatchObject({ rank: 2, total: 2 })
    expect(verified).not.toHaveProperty('wouldRank')
  })

  it('lists the builds waiting for it', async () => {
    const waiting = async () => (await call('GET', '/admin/builds/unverified', { admin: true })).body
    const act = async (path: string, body: unknown = {}) => {
      expect((await call('POST', `/admin/builds/${buildId}/${path}`, { admin: true, body })).status).toBe(200)
      await settle()
    }
    onKuro = false
    const { buildId } = await uploadedBuild()
    expect((await call('GET', '/admin/builds/unverified')).status).toBeGreaterThanOrEqual(401)
    const entry = { total: 1, builds: [{ buildId, resonatorId: '1108', formId: '1108', uid: A, name: null, score: 80 }] }
    expect(await waiting()).toMatchObject(entry)
    await act('hide')
    expect(await waiting()).toEqual({ total: 0, builds: [] })
    await act('restore')
    expect((await waiting()).total).toBe(1)
    await act('verified', { verified: true })
    expect(await waiting()).toEqual({ total: 0, builds: [] })
    await act('verified', { verified: false })
    expect((await waiting()).total).toBe(1)
    // a kuro card of the same build ends the wait
    onKuro = true
    await sendLink()
    await readQueued(snapshotOf('From Kuro', ['6000000', '6000001', '6000002']))
    expect(await waiting()).toEqual({ total: 0, builds: [] })
    expect(env.LB.sqlite.prepare('SELECT COUNT(*) AS n FROM unverified_builds').get()).toEqual({ n: 0 })
  })

  it('leaves a kuro build verified', async () => {
    onKuro = true
    await sendLink()
    await readQueued(snapshotOf('From Kuro', ['6000000']))
    await scoreQueued(70)
    const [buildId] = await boardIds()
    expect((await call('POST', `/admin/builds/${buildId}/verified`, { admin: true, body: { verified: false } })).status).toBe(400)
    expect(await boardIds()).toEqual([buildId])
  })
})

describe('a deleted build', () => {
  const build = snapshotOf('From Kuro', ['6000000'])
  const link = (cookie?: string) => call('POST', '/cards', { cookie, body: { input: NAME, turnstileToken: 'ok' } })

  async function deletedBuild(cookie: string) {
    onKuro = true
    const { cardId } = (await link()).body
    await readQueued(build)
    await scoreQueued(60)
    const [buildId] = await boardIds()
    expect((await call('DELETE', `/builds/${buildId}`, { cookie })).status).toBe(200)
    await settle()
    return { cardId, buildId }
  }

  it('returns as a new build when its owner submits its card again', async () => {
    const cookie = await claimSession(A)
    const { cardId, buildId } = await deletedBuild(cookie)
    expect(await link(cookie)).toMatchObject({ status: 202, body: { cardId, status: 'pending', duplicate: false } })
    await readQueued(build)
    await scoreQueued(60)
    const ids = await boardIds()
    expect(ids).toHaveLength(1)
    expect(ids).not.toContain(buildId)
    expect((await call('GET', `/cards/${cardId}`)).body).toMatchObject({ status: 'scored', buildId: ids[0] })
  })

  it('stays deleted for anyone else, a repeated read and a staff re-read', async () => {
    const { cardId } = await deletedBuild(await claimSession(A))
    for (const cookie of [undefined, await claimSession(B)]) {
      expect((await link(cookie)).body).toMatchObject({ cardId, status: 'rejected', rejectReason: 'deleted', duplicate: true })
    }
    expect((await call('POST', `/admin/cards/${cardId}/reread`, { admin: true, body: {} })).status).toBe(400)
    await env.READ_QUEUE.send({ cardId })
    expect(await readQueued(build)).toEqual([{ kind: 'skipped', reason: 'deleted' }])
    expect(await boardIds()).toEqual([])
  })

  it('does not stop its fresh card from claiming the uid', async () => {
    const { cardId } = await deletedBuild(await claimSession(A))
    vi.spyOn(Date, 'now').mockReturnValue(DRAWN + 60_000)
    const login = await call('POST', '/auth/card', { body: { input: NAME, turnstileToken: 'ok' }, services: { reader: readerOf(build) } })
    vi.mocked(Date.now).mockRestore()
    expect(login).toMatchObject({ status: 200, body: { uids: [{ uid: A }] } })
    expect((await call('GET', `/cards/${cardId}`)).body.rejectReason).toBeUndefined()
  })

  it('stays deleted for its owner once staff block its card', async () => {
    const cookie = await claimSession(A)
    const { cardId, buildId } = await deletedBuild(cookie)
    env.LB.sqlite.prepare(`INSERT INTO reports (id, build_id, subject_uid, reason, status, created_at) VALUES ('r1', ?, ?, 'other', 'open', 1)`).run(buildId, A)
    expect((await call('POST', '/admin/reports/r1', { admin: true, body: { status: 'resolved', blockCard: true } })).status).toBe(200)
    expect((await link(cookie)).body).toMatchObject({ cardId, status: 'rejected', rejectReason: 'blocked' })
  })
})

describe('the card store', () => {
  it('reads every card of a first-version shard as kuro\'s', () => {
    const db = new DatabaseSync(':memory:')
    const store = new RegistryStore(nodeSql(db), 3)
    const { card } = store.record({ linkHash: 'a', contentType: 'image/png', byteSize: 1, imageSha256: 's', source: 'kuro', lastModified: 1 }, 1)
    db.exec(`ALTER TABLE cards DROP COLUMN source; DELETE FROM meta WHERE k = 'schema'`)
    const reopened = new RegistryStore(nodeSql(db), 3)
    expect(reopened.get(card.no)?.source).toBe('kuro')
    // a second start leaves the migrated shard as it is
    expect(new RegistryStore(nodeSql(db), 3).get(card.no)?.source).toBe('kuro')
  })

  it('unblocks the cards blocked only by their player deleting the build', () => {
    const db = new DatabaseSync(':memory:')
    const store = new RegistryStore(nodeSql(db), 3)
    const blocked = (linkHash: string, actors: string[]) => {
      const { card } = store.record({ linkHash, contentType: 'image/png', byteSize: 1, imageSha256: 's', source: 'kuro', lastModified: 1 }, 1)
      store.setPlaced(card.no, Number(A), 1108, '1108-1', 1)
      for (const actor of actors) store.block(card.no, actor, 2)
      return card.no
    }
    const cards = [blocked('a', [`uid:${A}`]), blocked('b', ['account:x']), blocked('c', [`uid:${A}`, 'account:x']), blocked('d', [`uid:${A}`])]
    store.markErased([cards[3]], 3)
    db.exec(`UPDATE meta SET v = 2 WHERE k = 'schema'`)
    const next = new RegistryStore(nodeSql(db), 3)
    expect(cards.map((no) => next.get(no)).map((card) => [card?.status, card?.reject_reason]))
      .toEqual([['read', null], ['blocked', 'blocked'], ['blocked', 'blocked'], ['rejected', 'deleted']])
  })
})
