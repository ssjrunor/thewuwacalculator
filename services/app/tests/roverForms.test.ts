/*
  Author: Runor Ewhro
  description: checks that a rover board ranks both gender forms under the male id and lists each build with the form
               on its card.
*/

import { describe, expect, it } from 'vitest'
import { teamDamageOf } from '@lb/contract/api'
import { formsOf } from '../src/leaderboard/features/people/crossBoard.ts'
import { page, rowView } from '../src/leaderboard/board/reads.ts'
import { formatBuildId } from '../src/platform/shared/ids.ts'
import { facts, memoryBoard, rulesetDef, snapOf } from './board/support.ts'

const ROVER = 1406
const FEMALE = 1408

// a rover board with one scored build per form
function roverBoard() {
  const { store } = memoryBoard(ROVER)
  store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
  const [male, female] = [ROVER, FEMALE].map((form, i) => {
    const uid = 500_000_001 + i
    const { local } = store.builds.place({ uid, player: facts(uid), card: `c${i}`, snap: snapOf(uid, 0, i, form), snapHash: `h${i}`, seq: 0,
      drawnAt: 10, owner: true, verified: true, now: 10 }).placement
    store.scoring.recordScores([...store.ruleset(1)!.cells.values()].map((cell) => ({ rs: 1, local, gen: store.job(1, local)!.gen, cell: cell.cell,
      status: 'ok' as const, score: 100 + i, damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: null })), 12)
    return local
  })
  return { store, male, female }
}

describe('rover forms', () => {
  it('lists each build in the form on its card', () => {
    const { store, male, female } = roverBoard()
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => [row.local, row.formId])).toEqual([[female, '1408'], [male, '1406']])
    expect(rowView(store, female)!.formId).toBe('1408')
  })

  it('reads forms by build id, only from rover boards', async () => {
    const { store, female } = roverBoard()
    const asked: string[] = []
    const env = { BOARDS: { idFromName: (name: string) => name, get: (name: string) => ({
      standings: async (_: number, locals: number[]) => { asked.push(name); return locals.map((local) => rowView(store, local)) },
    }) } } as unknown as Parameters<typeof formsOf>[0]
    const rover = formatBuildId({ resonator: ROVER, local: female })
    const other = formatBuildId({ resonator: 1108, local: 1 })
    const form = await formsOf(env, [rover, other])
    expect([form(rover), form(other)]).toEqual(['1408', '1108'])
    expect(asked).toEqual(['1406'])
  })

  it('counts a female rover once in a team total from its members', () => {
    const team = { members: [{ resonatorId: '1408', damage: 100 }, { resonatorId: '1407', damage: 40 }], buffs: [] }
    expect(teamDamageOf(100, '1406', team)).toBe(140)
  })
})
