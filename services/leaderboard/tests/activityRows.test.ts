/*
  Author: Runor Ewhro
  description: checks the activity list's filters (GET /activity/rows) over every recent upload: a day, a rank, pins,
               the viewer's own and a search, paged by cursor, with hidden uids matched only through a pinned build.
*/

import { describe, expect, it } from 'vitest'
import { A, B, C, call, claimSession, seedPlayer, setUpAccountHarness } from './accountHarness.ts'

setUpAccountHarness()

const HOUR = 3600 * 1000
const ids = async (path: string, cookie?: string) => ((await call('GET', path, { cookie })).body.rows as Array<{ buildId: string }>).map((row) => row.buildId)

// three players' builds an hour apart, newest last: Alpha's ranks first, Gamma hides their uid
async function seedThree() {
  const t = Date.now() - 10 * HOUR
  const a = await seedPlayer(A, 'Alpha', 90, { at: t })
  const b = await seedPlayer(B, 'Beta', 50, { at: t + HOUR })
  const c = await seedPlayer(C, 'Gamma', 10, { at: t + 2 * HOUR, hide: true })
  return { t, a, b, c }
}

describe('activity rows', () => {
  it('filters by window, rank and search, newest first', async () => {
    const { t, a, b, c } = await seedThree()
    expect(await ids('/activity/rows')).toEqual([c, b, a])
    expect(await ids(`/activity/rows?start=${t + HOUR}&end=${t + 2 * HOUR}`)).toEqual([b])
    expect(await ids('/activity/rows?rank=1')).toEqual([a])
    expect(await ids('/activity/rows?rank=10')).toEqual([c, b, a])
    expect(await ids('/activity/rows?q=bet')).toEqual([b])
    expect(await ids('/activity/rows?q=zzz&qb=1108')).toEqual([c, b, a])
  })

  it('pages by cursor', async () => {
    const { a, b, c } = await seedThree()
    const first = (await call('GET', '/activity/rows?limit=2')).body
    expect(first.rows.map((row: { buildId: string }) => row.buildId)).toEqual([c, b])
    const second = (await call('GET', `/activity/rows?limit=2&cursor=${encodeURIComponent(first.next)}`)).body
    expect(second).toMatchObject({ rows: [{ buildId: a }], next: null })
  })

  it('matches a hidden uid only through a pinned build', async () => {
    const { b, c } = await seedThree()
    expect(await ids(`/activity/rows?pins=1&u=${B},${C}`)).toEqual([b])
    expect(await ids(`/activity/rows?pins=1&b=${c}`)).toEqual([c])
    expect(await ids('/activity/rows?pins=1')).toEqual([])
  })

  it("lists the viewer's own uploads", async () => {
    const { a } = await seedThree()
    expect(await ids('/activity/rows?mine=1')).toEqual([])
    expect(await ids('/activity/rows?mine=1', await claimSession(A))).toEqual([a])
  })
})
