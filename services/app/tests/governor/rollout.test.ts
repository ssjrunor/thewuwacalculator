/*
  Author: Runor Ewhro
  description: checks a governed rollout end to end on the harness's boards: the window's notice and staff alerts,
               scoring with the board version unchanged, go-live without the hourly upkeep, players back once
               standings are rechecked, cleanup of the old tables, the run's record, and held, abort, background,
               overrun and announced starts.
*/

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RolloutGovernor } from '../../src/leaderboard/features/rulesets/governor/RolloutGovernor.ts'
import type { RunView } from '../../src/leaderboard/features/rulesets/governor/phases.ts'
import { governorOf } from '../../src/leaderboard/shared/governor.ts'
import { boardOf } from '../../src/leaderboard/shared/stubs.ts'
import { settleDeadScores } from '../../src/leaderboard/scorer/queue.ts'
import { memoryNamespace } from '../durableObjects.ts'
import { batchOf } from '../support.ts'
import { boardDb, call, env, scoreCells, scoreQueued, seedPlayer, settle, setUpAccountHarness, takeCells, A, B } from '../accountHarness.ts'

setUpAccountHarness()

const NEXT = 'next'
const ALERTS = 'https://discord.example.test/alerts'
const alerts: string[] = []

beforeAll(() => {
  const prior = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input)
    if (address === ALERTS) {
      alerts.push(JSON.parse(String(init!.body)).content)
      return new Response(null, { status: 204 })
    }
    return prior(input, init)
  })
})

beforeEach(async () => {
  alerts.length = 0
  Object.assign(env, { GOVERNOR: memoryNamespace(RolloutGovernor, () => env), GOVERNOR_SPREAD_MS: '0', ALERT_WEBHOOK: ALERTS })
  await env.LB_DATA.put(`rulesets/${NEXT}/manifest.json`, JSON.stringify({ id: NEXT, files: { anchors: 'anchors/' },
    hashes: { 'anchors/1108/t1-21020086.json': { bytes: 1, sha256: 'anchor' } },
    scenarios: [{ id: `${NEXT}:1108:t1:21020086`, resonatorId: '1108', teamId: 't1', weapon: { id: '21020086' } }] }))
  await seedPlayer(A, 'Alpha', 120)
  await seedPlayer(B, 'Beta', 110)
  env.DB.sqlite.exec(`
    UPDATE rulesets SET fingerprint = 'old-fp' WHERE id = 'ruleset';
    INSERT INTO rulesets (id, no, game_ver, engine_ver, rotation_ver, manifest_key, manifest_sha256, status, created_at, fingerprint)
      VALUES ('${NEXT}', 2, 'test', 'test', 'test', 'manifest', 'hash', 'building', 2, 'new-fp');
    INSERT INTO scenarios (id, rs, ruleset_id, resonator_id, cell, team_id, recipe_sha256, team_key, weapon_id, weapon_rank, weapon_role,
      team_rank, members)
      VALUES ('${NEXT}:1108:t1:21020086', 2, '${NEXT}', '1108', 0, 't1', 'hash', '1108-1109-1110', '21020086', 1, 'signature', 1,
        '["1108","1109","1110"]');
  `)
})

const governor = () => governorOf(env)!
const live = () => (env.DB.sqlite.prepare(`SELECT value FROM settings WHERE key = 'live_ruleset'`).get() as { value: string }).value
const status = async () => (await call('GET', '/status')).body
// staff read the rollout's progress; the public status leaves it out
const staffStatus = async () => (await call('GET', '/admin/status', { devAdmin: true })).body
const phase = async () => (await governor().view()).run?.phase
const ship = (body: Record<string, unknown> = {}) => call('POST', `/admin/rulesets/${NEXT}/rollout`, { devAdmin: true, body })
const control = (action: string) => call('POST', `/admin/rulesets/${NEXT}/rollout/control`, { devAdmin: true, body: { action } })

// run the boards and the governor until the run reaches `until` or stops changing
async function runTo(until: string, rounds = 12): Promise<string | undefined> {
  for (let round = 0; round < rounds; round++) {
    const now = await phase()
    if (now === until) return now
    await settle(120_000)
    await governor().tick()
  }
  return phase()
}

describe('governed rollouts', () => {
  it('runs a window from its notice to cleanup, with the board version unchanged until go-live', async () => {
    const started = await ship()
    // installing the new ruleset moves the version once
    const versionBefore = await boardOf(env, 1108).ver(1108)
    expect(started.status).toBe(202)
    expect((started.body as RunView).run).toMatchObject({ rulesetId: NEXT, profile: 'window', phase: 'scoring' })
    // read-only with the rollout on the notice, and staff alerted
    expect((await staffStatus()).notice).toMatchObject({ mode: 'read_only', rollout: { id: NEXT } })
    const during = await status()
    expect(during.notice).toMatchObject({ mode: 'read_only' })
    expect(during.notice.rollout).toBeUndefined()
    expect(alerts).not.toHaveLength(0)
    // staff cannot end the rollout's notice by hand
    const refused = await call('POST', '/admin/status', { devAdmin: true, body: { action: 'end' } })
    expect(refused.status).toBe(400)

    // the boards fan out under the governor's budget, and the version players read is unchanged
    await settle(120_000)
    const [first, second] = takeCells()
    expect(first).toBeDefined()
    await scoreCells([first, second], 90)
    await settle()
    expect(await boardOf(env, 1108).ver(1108)).toBe(versionBefore)
    expect((await governor().view()).boards[0]).toMatchObject({ resonator: 1108 })

    // go-live without the hourly upkeep, then players come back and the old tables are removed
    expect(await runTo('done')).toBe('done')
    expect(live()).toBe(NEXT)
    expect(await boardOf(env, 1108).ver(1108)).not.toBe(versionBefore)
    const after = await status()
    expect(after.notice ?? null).toBeNull()
    expect(boardDb().prepare(`SELECT name FROM sqlite_master WHERE name LIKE 'retired_%'`).all()).toEqual([])
    const record = env.DB.sqlite.prepare(`SELECT outcome, phase, profile, builds FROM rollout_runs WHERE ruleset_id = ?`).get(NEXT)
    expect(record).toEqual({ outcome: 'live', phase: 'done', profile: 'window', builds: 2 })
    const phases = JSON.parse((env.DB.sqlite.prepare(`SELECT phases FROM rollout_runs`).get() as { phases: string }).phases)
    expect(Object.keys(phases)).toEqual(expect.arrayContaining(['starting', 'scoring', 'flipping', 'after', 'reopened', 'cleanup', 'done']))
  })

  it('enters the held phase on errored builds and goes live once they score', async () => {
    await ship()
    await settle(120_000)
    await settleDeadScores(batchOf<unknown>(env.SCORE_QUEUE.take()).batch, env as never, Date.now())
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await runTo('held')).toBe('held')
    } finally {
      quiet.mockRestore()
    }
    expect(live()).toBe('ruleset')
    expect((await status()).notice.updates).not.toHaveLength(0)

    await call('POST', `/admin/rulesets/${NEXT}/rescore`, { devAdmin: true, body: { errors: true } })
    await scoreQueued(90)
    expect(await runTo('done')).toBe('done')
    expect(live()).toBe(NEXT)
  })

  it('aborts before go-live, leaving the live ruleset and ending the notice', async () => {
    await ship()
    await settle(120_000)
    const aborted = await control('abort')
    expect((aborted.body as RunView).run?.phase).toBe('aborted')
    expect(live()).toBe('ruleset')
    expect((await status()).notice ?? null).toBeNull()
    expect(env.DB.sqlite.prepare(`SELECT outcome FROM rollout_runs`).get()).toEqual({ outcome: 'aborted' })
    // the governor accepts the next rollout
    expect((await governor().view()).run?.phase).toBe('aborted')
  })

  it('announces a later start, and moves an overrunning window to the background', async () => {
    const at = Date.now() + 3_600_000
    const scheduled = await ship({ at, window: 1 })
    expect((scheduled.body as RunView).run).toMatchObject({ phase: 'scheduled', startsAt: at })
    expect((await staffStatus()).upcoming).toMatchObject({ startsAt: at, rollout: { id: NEXT } })
    expect((await status()).upcoming.rollout).toBeUndefined()
    // a second rollout waits for this one
    expect((await ship()).status).toBe(409)
    // staff cannot start the rollout's announcement by hand
    expect((await call('POST', '/admin/status', { devAdmin: true, body: { action: 'start' } })).status).toBe(400)

    vi.useFakeTimers({ now: at + 1, toFake: ['Date'] })
    try {
      await governor().tick()
      expect(await phase()).toBe('scoring')
      // the window of 1 ms has run out: staff are alerted once, then again only after OVERRUN_REPEAT_MS
      const before = alerts.length
      vi.setSystemTime(at + 60_000)
      await governor().tick()
      expect(alerts).toHaveLength(before + 1)
      vi.setSystemTime(at + 120_000)
      await governor().tick()
      expect(alerts).toHaveLength(before + 1)

      const moved = await control('background')
      expect((moved.body as RunView).run?.profile).toBe('background')
      expect((await status()).notice).toMatchObject({ mode: 'open' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('runs a background rollout with the service open', async () => {
    const started = await ship({ background: true })
    expect((started.body as RunView).run).toMatchObject({ profile: 'background', phase: 'scoring' })
    expect((await status()).notice).toMatchObject({ mode: 'open' })
    await settle(120_000)
    await scoreQueued(90)
    expect(await runTo('done')).toBe('done')
    expect(live()).toBe(NEXT)
  })

  it('pauses admission and resumes it', async () => {
    await ship()
    expect(((await control('pause')).body as RunView).run?.paused).toBe(true)
    expect(await governor().report({ resonator: 1108, open: 0, oldestMs: 0, done: 0, busyMs: 0, spanMs: 1, outbox: 0, d1Batches: 0, d1Ms: 0,
      d1Errors: 0, standings: false, retiring: false })).toMatchObject({ openJobs: 0, governed: true })
    expect(((await control('resume')).body as RunView).run?.paused).toBe(false)
    expect((await control('nonsense')).status).toBe(400)
  })
})
