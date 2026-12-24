/*
  Author: Runor Ewhro
  description: checks the Energy Regen filter of a board (GET /boards/:id?erMin=&erMax=) through the real routes:
               totals, rows with board ranks, cursor pages and refused requests.
*/

import { describe, expect, it } from 'vitest'
import { call, env, placeScored, setUpAccountHarness } from './accountHarness.ts'
import { packStats } from '../src/leaderboard/shared/statsPack.ts'

setUpAccountHarness()

// a player row and a build scored `score` with stats at `er` percent
async function scoredAt(uid: string, name: string, er: number, score: number) {
  env.DB.sqlite.prepare(`INSERT OR IGNORE INTO players (uid, region, last_name, hide_uid, first_seen_at, last_seen_at) VALUES (?, '5', ?, 0, 1, 1)`)
    .run(uid, name)
  await placeScored(uid, score, { name, stats: statsAt(er) })
}

const statsAt = (energyRegen: number) => packStats({ atk: 2000, hp: 10000, def: 1000, energyRegen, critRate: 50, critDmg: 200,
  attributeBonus: 30, basicAttack: 0, heavyAttack: 0, resonanceSkill: 0, resonanceLiberation: 0, critValue: 200 })

type Page = { total: number; offset: number; rows: Array<{ rank: number; name: string | null; stats: { energyRegen: number } | null }>
  next?: string | null; searched?: number }

describe('Energy Regen filter', () => {
  it('lists the range\'s builds with their board ranks, page by page', async () => {
    // scores descend with the list: #1 at 160% ER to #5 at 100%
    const placed: Array<[string, number, number]> = [['500000011', 160, 150], ['500000012', 131, 140], ['500000013', 118, 130],
      ['500000014', 112, 120], ['500000015', 100, 110]]
    for (const [uid, er, score] of placed) await scoredAt(uid, `p${er}`, er, score)

    const whole = (await call('GET', '/boards/1108?erMin=110&erMax=135')).body as Page
    expect(whole.total).toBe(3)
    expect(whole.rows.map((row) => [row.rank, row.name])).toEqual([[2, 'p131'], [3, 'p118'], [4, 'p112']])
    expect(whole.next).toBeNull()
    expect(whole.searched).toBe(5)

    // one row a page: each continues from the last
    const seen: string[] = []
    let after: string | null | undefined = null
    for (let read = 0; read < 5; read += 1) {
      const part = (await call('GET', `/boards/1108?erMin=110&erMax=135&limit=1${after ? `&after=${after}` : ''}`)).body as Page
      expect(part.offset).toBe(seen.length)
      seen.push(...part.rows.map((row) => row.name!))
      after = part.next
      if (!after) break
    }
    expect(seen).toEqual(['p131', 'p118', 'p112'])

    // open ends
    expect(((await call('GET', '/boards/1108?erMin=130')).body as Page).rows.map((row) => row.name)).toEqual(['p160', 'p131'])
    expect(((await call('GET', '/boards/1108?erMax=115')).body as Page).rows.map((row) => row.name)).toEqual(['p112', 'p100'])
  })

  it('rejects a range off the 5% steps, an offset with a range, and a cursor without one', async () => {
    await scoredAt('500000021', 'p120', 120, 120)
    for (const query of ['erMin=112', 'erMin=130&erMax=120', 'erMin=110&offset=100', 'after=-1.2.0', 'erMin=110&after=x']) {
      expect((await call('GET', `/boards/1108?${query}`)).status).toBe(400)
    }
  })
})
