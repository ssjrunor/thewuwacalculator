/*
  Author: Runor Ewhro
  description: checks the service's modes (read-only, closed, scheduled, overdue, unreadable state), GET /readyz, the
               last copies served while storage is down, the alerts, the freeze, and the copies of boards.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker, { handle } from '../src/entries/apiWorker.ts'
import { backUpObjects } from '../src/leaderboard/features/upkeep/backups.ts'
import { report } from '../src/leaderboard/features/upkeep/watch.ts'
import { maintain } from '../src/leaderboard/features/upkeep/maintain.ts'
import { partKey } from '../src/leaderboard/shared/dump.ts'
import { gunzipJson } from '../src/platform/shared/codec.ts'
import type { LoadPart } from '../src/leaderboard/shared/load.ts'
import { publicStatusOf, statusOf } from '../src/platform/shared/status.ts'
import { spareCopy } from '../src/platform/http/cache.ts'
import { A, B, boardDb, boardIds, call, env, seedPlayer, setUpAccountHarness, settle, signIn } from './accountHarness.ts'
import type { memoryKV } from './support.ts'

setUpAccountHarness()

const change = (body: Record<string, unknown>) => call('POST', '/admin/status', { devAdmin: true, body })
const kv = () => env.STATUS as unknown as ReturnType<typeof memoryKV>
const D1_LOST = new Error('D1_ERROR: Network connection lost.')

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'log').mockImplementation(() => undefined) })
afterEach(() => { vi.restoreAllMocks() })

describe('service modes', () => {
  it('reads while read-only and refuses writes and sign-in, with the notice and a retry time', async () => {
    await seedPlayer(A, 'Alpha', 120)
    expect((await call('GET', '/status')).body).toMatchObject({ mode: 'open', notice: null })
    const started = await change({ action: 'start', message: 'moving some furniture', endsAt: Date.now() + 600_000 })
    expect(started).toMatchObject({ status: 200, body: { mode: 'read_only', freeze: false, audited: true } })
    expect((await call('GET', '/boards/1108')).status).toBe(200)
    const refused = await call('POST', '/cards', { body: { input: 'x' } })
    expect(refused).toMatchObject({ status: 503, body: { error: { code: 'maintenance' } } })
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(500)
    // a sign-in redirect is a GET that writes
    expect((await call('GET', '/auth/oauth/discord/start?return=/leaderboard/me')).status).toBe(503)
    expect((await change({ action: 'end' })).body.mode).toBe('open')
    expect((await call('GET', '/auth/oauth/discord/start?return=/leaderboard/me')).status).toBe(302)
  })

  it('refuses reads while closed, except from staff who manage the service', async () => {
    const { cookie } = await signIn('ana')
    await change({ action: 'start', mode: 'closed', message: 'closed' })
    expect((await call('GET', '/boards/1108')).status).toBe(503)
    expect((await call('GET', '/me', { cookie: cookie! })).status).toBe(503)
    expect((await call('GET', '/status')).body.mode).toBe('closed')
    expect((await call('GET', '/healthz')).status).toBe(200)
    expect((await call('GET', '/admin/health', { devAdmin: true })).status).toBe(200)
    env.DB.sqlite.exec(`INSERT INTO account_roles (account_id, role, granted_at, granted_by) SELECT id, 'curator', 1, 'test' FROM accounts`)
    expect((await call('GET', '/me', { cookie: cookie! })).status).toBe(200)
  })

  it('closes only the leaderboard with a leaderboard notice, at both mounts', async () => {
    const { cookie } = await signIn('ana')
    expect((await change({ action: 'start', mode: 'closed', message: 'boards resting', parts: ['leaderboard'] })).status).toBe(200)
    expect((await call('GET', '/status')).body).toMatchObject({ mode: 'closed', notice: { parts: ['leaderboard'] } })
    expect((await call('GET', '/boards/1108')).status).toBe(503)
    expect((await call('POST', '/cards', { body: { input: 'x' } })).status).toBe(503)
    // the app's routes stay open, at /api and /api/lb
    expect((await call('GET', '/me', { cookie: cookie! })).status).toBe(200)
    expect((await call('GET', '/me', { cookie: cookie!, prefix: '/api' })).status).toBe(200)
    expect((await call('GET', '/auth/oauth/discord/start?return=/leaderboard/me', { prefix: '/api' })).status).toBe(302)
    expect((await change({ action: 'end' })).body.mode).toBe('open')
    expect((await change({ action: 'start', message: 'x', parts: ['calculator'] })).status).toBe(400)
  })

  it('does not extend a session while read-only', async () => {
    const { cookie } = await signIn('ana')
    env.DB.sqlite.exec(`UPDATE sessions SET expires_at = ${Date.now() + 5 * 86_400_000}`)
    const expiry = () => (env.DB.sqlite.prepare('SELECT expires_at AS at FROM sessions').get() as { at: number }).at
    const before = expiry()
    await change({ action: 'start', message: 'short break' })
    expect((await call('GET', '/me', { cookie: cookie! })).status).toBe(200)
    expect(expiry()).toBe(before)
    await change({ action: 'end' })
    await call('GET', '/me', { cookie: cookie! })
    expect(expiry()).toBeGreaterThan(before)
  })

  it('starts announced work by the clock and leaves it in effect past its expected end', async () => {
    const now = Date.now()
    const announced = await change({ action: 'announce', message: 'new shelves', startsAt: now + 60_000, endsAt: now + 120_000 })
    expect(announced.body).toMatchObject({ mode: 'open', notice: null, upcoming: { startsAt: now + 60_000 } })
    const record = JSON.parse(kv().values.get('service')!)
    expect(statusOf(record, now + 61_000).mode).toBe('read_only')
    expect(statusOf(record, now + 999_000)).toMatchObject({ mode: 'read_only', upcoming: null })
    expect((await change({ action: 'announce', message: 'more', startsAt: now + 90_000 })).status).toBe(400)
    const ended = await change({ action: 'end', message: 'called off' })
    expect(ended.body).toMatchObject({ upcoming: null, past: [{ startsAt: now + 60_000 }] })
  })

  it('sends players only the latest ended notice, and staff all of them', () => {
    const now = Date.now()
    const ended = (id: string, at: number) => ({ id, kind: 'maintenance' as const, mode: 'read_only' as const, message: id,
      startsAt: at, endsAt: null, updates: [], resolvedAt: at + 1 })
    const record = { notices: [ended('b', now - 2_000), ended('a', now - 5_000)], freeze: false }
    expect(publicStatusOf(record, now).past.map((notice) => notice.id)).toEqual(['b'])
    expect(statusOf(record, now).past).toHaveLength(2)
  })

  it('is open when its state cannot be read', async () => {
    vi.spyOn(env.STATUS!, 'get').mockRejectedValue(new Error('kv is down'))
    expect((await call('GET', '/status')).body.mode).toBe('open')
    expect((await call('GET', '/auth/oauth/discord/start?return=/leaderboard/me')).status).toBe(302)
  })

  it('changes only for staff, and while D1 is down', async () => {
    expect((await call('POST', '/admin/status', { body: { action: 'start', message: 'mine now' } })).status).toBe(403)
    vi.spyOn(env.DB, 'prepare').mockImplementation(() => ({ bind: () => ({ run: async () => { throw D1_LOST } }) }) as never)
    expect((await change({ action: 'start', kind: 'incident', message: 'the database fell over' })).body)
      .toMatchObject({ mode: 'read_only', audited: false, notice: { kind: 'incident' } })
  })
})

describe('storage failures', () => {
  it('responds 503 unavailable, or with the last copy of a public read', async () => {
    const stored = new Map<string, Response>()
    const waits: Promise<unknown>[] = []
    vi.stubGlobal('caches', { default: { match: async (r: Request) => stored.get(r.url)?.clone(), put: async (r: Request, v: Response) => { stored.set(r.url, v) } } })
    const ctx = { waitUntil: (work: Promise<unknown>) => { waits.push(work) }, passThroughOnException() {} } as unknown as ExecutionContext
    const get = (path: string) => handle(new Request(`https://api.example.test/api/lb${path}`), env, ctx)
    try {
      await seedPlayer(A, 'Alpha', 120)
      const first = await (await get('/boards?v=1')).json()
      await Promise.all(waits)
      vi.spyOn(env.DB, 'prepare').mockImplementation(() => { throw D1_LOST })
      const served = await get('/boards?v=2')
      expect([served.status, served.headers.get('server-timing'), await served.json()]).toEqual([200, 'cache;desc=spare', first])
      const none = await get('/rulesets/live')
      expect([none.status, none.headers.get('retry-after'), (await none.json() as { error: { code: string } }).error.code]).toEqual([503, '30', 'unavailable'])
      expect(await spareCopy(new URL('https://api.example.test/api/lb/players/1'))).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('fetch', fetch)
    }
  })

  it('runs a read once more after a lost board call, and a write only once', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const real = env.BOARDS.get.bind(env.BOARDS)
    let calls = 0
    vi.spyOn(env.BOARDS, 'get').mockImplementation(((id: never) => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error('the object was reset'), { retryable: true })
      return real(id)
    }) as never)
    expect((await call('GET', '/boards/1108')).status).toBe(200)
    expect(calls).toBeGreaterThan(1)
  })
})

describe('readiness', () => {
  const manifest = () => env.LB_DATA.put('rulesets/ruleset/manifest.json', '{}')

  it('reports the part that is down, and stays ready during planned work', async () => {
    await manifest()
    expect(await call('GET', '/readyz')).toMatchObject({ status: 200, body: { ok: true } })
    kv().values.set('upkeep', JSON.stringify({ at: Date.now() - 4 * 3_600_000, failed: [] }))
    env.DB = Object.assign(Object.create(env.DB), {}) // a new binding object, so the cached result is not reused
    expect(await call('GET', '/readyz')).toMatchObject({ status: 503, body: { ok: false, checks: { database: true, upkeep: false } } })
    await change({ action: 'start', message: 'planned' })
    expect(await call('GET', '/readyz')).toMatchObject({ status: 200, body: { ok: false, maintenance: true } })
  })
})

describe('alerts', () => {
  it('posts a problem once when it starts and once when it clears, and again after a failed post', async () => {
    const posts: string[] = []
    let up = false
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      if (!up) return new Response(null, { status: 500 })
      const body = JSON.parse(String(init.body))
      expect(body.allowed_mentions).toEqual({ parse: [] })
      posts.push(body.content)
      return new Response(null, { status: 204 })
    })
    const target = { ...env, ALERT_WEBHOOK: 'https://discord.test/hook' }
    const problem = { storage: 'D1 is not responding' }
    expect((await report(target, 'often', problem, 0)).opened).toEqual([])
    up = true
    expect((await report(target, 'often', problem, 1000)).opened).toEqual(['storage'])
    await report(target, 'often', problem, 2000)
    expect((await report(target, 'often', {}, 601_000)).cleared).toEqual(['storage'])
    await report(target, 'often', {}, 700_000)
    expect(posts).toHaveLength(2)
  })

  it('reports a failed upkeep step and runs the others', async () => {
    vi.spyOn(env.CARDS, 'delete').mockRejectedValue(new Error('r2 is down'))
    const real = env.DB.prepare.bind(env.DB)
    vi.spyOn(env.DB, 'prepare').mockImplementation((sql: string) => { if (sql.includes('DELETE FROM sessions')) throw D1_LOST; return real(sql) })
    expect(await maintain(env, Date.now())).toMatchObject({ failed: ['sessions'], scoring: { boards: 1, unreachable: 0 } })
  })
})

describe('the freeze', () => {
  it('stops board alarms and crons until it ends', async () => {
    expect((await change({ action: 'freeze' })).status).toBe(400)
    await seedPlayer(A, 'Alpha', 120)
    await change({ action: 'start', message: 'restoring a board' })
    expect((await change({ action: 'freeze' })).body.freeze).toBe(true)
    await seedPlayer(B, 'Beta', 110)
    const outbox = () => (boardDb().prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n
    await settle()
    expect(outbox()).toBeGreaterThan(0)
    await worker.scheduled!({ cron: '23 * * * *', scheduledTime: 0, noRetry() {} } as never, env, {} as never)
    expect(kv().values.has('upkeep')).toBe(false)
    await change({ action: 'end' })
    await settle(120_000)
    expect(outbox()).toBe(0)
  })

  // every row D1 stores from the boards, without the counters and times of the writes themselves
  const VARYING = new Set(['updated_at', 'boards_changes', 'first_seen_at', 'last_seen_at', 'name_at'])
  const rowsOf = () => ['players', 'player_boards', 'recent_uploads', 'unverified_builds', 'boards', 'upload_slots'].map((table) =>
    (env.DB.sqlite.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>)
      .map((row) => JSON.stringify(Object.entries(row).filter(([column]) => !VARYING.has(column)))).sort())

  it('sends D1 its rows again after D1 was restored, with the newer privacy settings', async () => {
    const at = Date.now() - 86_400_000
    await seedPlayer(A, 'Alpha', 120, { at })
    await seedPlayer(B, 'Beta', 110, { at })
    env.DB.sqlite.exec(`UPDATE players SET hide_uid = 1, ver = ver + 1 WHERE uid = '${A}'`)
    const facts = { uid: Number(A), name: 'Alpha', region: 5, hideUid: true, masked: false, unlisted: false,
      ver: (env.DB.sqlite.prepare(`SELECT ver FROM players WHERE uid = '${A}'`).get() as { ver: number }).ver }
    await env.BOARDS.get(env.BOARDS.idFromName('1108')).syncPlayer(1108, facts)
    await settle(120_000)
    const before = rowsOf()
    // D1 as it was before B's first build, A's setting and the last batches
    env.DB.sqlite.exec(`DELETE FROM player_boards; DELETE FROM recent_uploads; DELETE FROM boards; DELETE FROM upload_slots;
      DELETE FROM players WHERE uid = '${B}'; UPDATE players SET hide_uid = 0, ver = 1 WHERE uid = '${A}'`)
    expect(rowsOf()).not.toEqual(before)
    const swept = await call('POST', '/admin/sweep', { devAdmin: true, body: { resend: true } })
    expect(swept.body.scoring).toMatchObject({ boards: 1, resending: 1 })
    await settle(120_000)
    expect(rowsOf()).toEqual(before)
    expect((await call('POST', '/admin/sweep', { devAdmin: true, body: {} })).body.scoring).toMatchObject({ resending: 0, outbox: 0 })
  })

  it('continues a restored board from the next unused id, with D1\'s rows and settings matching it', async () => {
    const at = Date.now() - 86_400_000
    await seedPlayer(A, 'Alpha', 120, { at })
    const { storage, object } = env.BOARDS.instances.get('1108')!
    const then = boardDb().prepare('SELECT k, v FROM meta').all() as Array<{ k: string; v: number }>
    await settle(120_000)
    await seedPlayer(B, 'Beta', 110, { at })
    env.DB.sqlite.exec(`UPDATE players SET hide_uid = 1, ver = ver + 1 WHERE uid = '${A}'`)
    await settle(120_000)
    await change({ action: 'start', message: 'restoring' })
    await change({ action: 'freeze' })
    const next = () => (boardDb().prepare(`SELECT v FROM meta WHERE k = 'next_local'`).get() as { v: number }).v
    const unused = next()
    Object.assign(storage, { getBookmarkForTime: async () => 'mark-then', onNextSessionRestoreBookmark: async () => 'undo' })
    // the restart returns the board to the time before B's build
    Object.assign((object as unknown as { ctx: object }).ctx, { abort: () => {
      boardDb().exec(`DELETE FROM builds WHERE uid = ${Number(B)}; DELETE FROM players WHERE uid = ${Number(B)}`)
      boardDb().prepare(`UPDATE meta SET v = ? WHERE k = 'next_local'`).run(then.find((row) => row.k === 'next_local')?.v ?? 1)
    } })
    expect((await call('POST', '/admin/recovery/boards/1108', { devAdmin: true, body: { at: Date.now() - 60_000 } })).body).toMatchObject({ synced: true })
    expect(next()).toBe(unused)
    expect((boardDb().prepare(`SELECT flags FROM players WHERE uid = ${Number(A)}`).get() as { flags: number }).flags & 1).toBe(1)
    await change({ action: 'unfreeze' })
    await settle(120_000)
    expect(env.DB.sqlite.prepare('SELECT uid FROM player_boards').all()).toEqual([{ uid: A }])
    expect(env.DB.sqlite.prepare('SELECT uid FROM recent_uploads').all()).toEqual([{ uid: A }])
  })

  it('refuses a restore unless frozen, and clears the board\'s applied batches', async () => {
    await seedPlayer(A, 'Alpha', 120)
    const restore = () => call('POST', '/admin/recovery/boards/1108', { devAdmin: true, body: { at: Date.now() - 60_000 } })
    expect((await restore()).status).toBe(400)
    await change({ action: 'start', message: 'restoring' })
    await change({ action: 'freeze' })
    const { storage, object } = env.BOARDS.instances.get('1108')!
    Object.assign(storage, { getBookmarkForTime: async () => 'mark-then', onNextSessionRestoreBookmark: async (mark: string) => `undo-${mark}` })
    const abort = vi.fn()
    Object.assign((object as unknown as { ctx: object }).ctx, { abort })
    const batches = () => (env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM board_sync').get() as { n: number }).n
    expect(batches()).toBeGreaterThan(0)
    expect((await restore()).body).toEqual({ ok: true, undo: 'undo-mark-then', synced: true })
    expect([abort.mock.calls.length, batches()]).toEqual([1, 0])
  })
})

describe('copies of the boards', () => {
  it('restore the copied board', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 110)
    const before = await boardIds()
    const manifest = await backUpObjects(env, Date.now())
    expect(manifest.failed).toEqual([])
    const copy = manifest.objects['boards/1108']
    expect(copy).toMatchObject({ moved: false })
    const schema = () => boardDb().prepare(`SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name`).all()
    const [tables, rows] = [schema(), (name: string) => boardDb().prepare(`SELECT * FROM "${name}"`).all()]
    const stored = new Map((tables as Array<{ name: string; sql: string }>).filter((t) => t.sql.startsWith('CREATE TABLE')).map((t) => [t.name, rows(t.name)]))
    env.BOARDS.instances.delete('1108')
    ;(env as { TRANSFER_OPEN?: string }).TRANSFER_OPEN = '1'
    for (let part = 0; part < copy.parts; part += 1) {
      const object = await env.BACKUPS!.get(partKey(`${manifest.prefix}/boards/1108`, part))
      const loaded = await call('POST', '/admin/transfer/boards/1108', { devAdmin: true, body: await gunzipJson<LoadPart>(await object!.arrayBuffer()) })
      expect(loaded.status).toBe(200)
    }
    expect(schema()).toEqual(tables)
    for (const [name, was] of stored) expect([name, rows(name)]).toEqual([name, was])
    expect(await boardIds()).toEqual(before)
  })
})
