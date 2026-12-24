/*
  Author: Runor Ewhro
  description: checks the weapons a build is ranked on, the lean cells off them, and the walk that ranks scored builds
               again when a ruleset's weapon match arrives.
*/

import { describe, expect, it } from 'vitest'
import { matchWeapons, pickRanked, rankedWeapons, weaponStatsOf } from '../../src/leaderboard/board/weaponMatch.ts'
import { BoardStore } from '../../src/leaderboard/board/store.ts'
import { page } from '../../src/leaderboard/board/reads.ts'
import type { CellResult } from '../../src/leaderboard/shared/board.ts'
import { packSnapshot, unpackSnapshot } from '../../src/leaderboard/shared/snapshotPack.ts'
import { facts, memoryBoard, rulesetDef, snapOf } from './support.ts'

const SIG = 21010011
const ALT = 21010012
const CRIT = 21010013
const CATALOG = [
  { id: String(SIG), statKey: 'critRate', statValue: 24.3 },
  { id: String(ALT), statKey: 'atkPercent', statValue: 36.45 },
  { id: String(CRIT), statKey: 'critRate', statValue: 20.25 },
  // off the board
  { id: '21010021', statKey: 'critRate', statValue: 20.25 },
  { id: '21010022', statKey: 'critRate', statValue: 8.1 },
  { id: '21010023', statKey: 'energyRegen', statValue: 32.4 },
]

describe('weapon match', () => {
  it('matches same stat and value first, then same stat, and excludes the rest', () => {
    expect(matchWeapons(CATALOG, [SIG, ALT, CRIT])).toEqual({ 21010021: [CRIT], 21010022: [SIG, CRIT] })
  })

  it('ranks a card weapon on itself, its matches, or every weapon', () => {
    const board = new Map([[SIG, 1], [ALT, 2], [CRIT, 3]])
    const match = matchWeapons(CATALOG, board.keys())
    expect(rankedWeapons(board, match, String(ALT))).toEqual(new Set([ALT]))
    expect(rankedWeapons(board, match, '21010022')).toEqual(new Set([SIG, CRIT]))
    expect(rankedWeapons(board, match, '21010023')).toBeNull()
    expect(rankedWeapons(board, match, null)).toBeNull()
    // before the catalog is read, an off-board weapon ranks on every weapon, and a board weapon on itself
    expect(rankedWeapons(board, null, '21010021')).toBeNull()
    expect(rankedWeapons(board, null, String(SIG))).toEqual(new Set([SIG]))
  })

  it('picks the best cell on the ranked weapons, else the best cell anywhere', () => {
    const cells = [{ cell: 0, q: 90, weapon: SIG }, { cell: 1, q: 95, weapon: ALT }, { cell: 2, q: 80, weapon: SIG }]
    const weaponOf = (cell: number) => cells[cell].weapon
    const better = (a: { q: number }, b: { q: number }) => a.q > b.q
    expect(pickRanked(cells, weaponOf, new Set([SIG]), better)?.cell).toBe(0)
    expect(pickRanked(cells, weaponOf, null, better)?.cell).toBe(1)
    expect(pickRanked(cells, weaponOf, new Set([CRIT]), better)?.cell).toBe(1)
  })

  it('reads a ruleset catalog down to its stats', () => {
    expect(weaponStatsOf([{ id: 21010011, statKey: 'critRate', statValue: 24.3, name: 'x' }, { id: 'y' }, null]))
      .toEqual([{ id: '21010011', statKey: 'critRate', statValue: 24.3 }])
    expect(() => weaponStatsOf({})).toThrow()
  })
})

const UID = 500_000_001

function placeWith(store: BoardStore, weapon: string | null, salt: number, now: number) {
  const snapshot = unpackSnapshot(snapOf(UID, 0, salt))
  snapshot.weapon = { id: weapon, level: 90 }
  return store.builds.place({ uid: UID, player: facts(UID), card: `c-${salt}`, snap: packSnapshot(snapshot), snapHash: `h-${salt}`, seq: 0,
    drawnAt: now, owner: true, verified: true, now }).placement
}

// team a scores 100 on SIG, 110 on ALT, 105 on CRIT; teams b and c score lower
function scoreAll(store: BoardStore, local: number, now: number) {
  const job = store.job(1, local)!
  const byWeapon: Record<number, number> = { [SIG]: 100, [ALT]: 110, [CRIT]: 105 }
  const results: CellResult[] = [...store.ruleset(1)!.cells.values()].map((cell) => ({
    rs: 1, local, gen: job.gen, cell: cell.cell, status: 'ok', score: byWeapon[cell.weaponId] - cell.teamRank * 20,
    damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: `{"cell":${cell.cell}}` }))
  store.scoring.recordScores(results, now)
}

const rankedWeapon = (store: BoardStore, local: number) => store.ruleset(1)!.cells.get(store.job(1, local)!.best_cell!)!.weaponId

describe('ranked weapon on a board', () => {
  function board(withMatch: boolean) {
    const made = memoryBoard()
    const def = rulesetDef(1, { weapons: [SIG, ALT, CRIT] })
    made.store.catalog.installRuleset({ ...def, weaponMatch: withMatch ? matchWeapons(CATALOG, [SIG, ALT, CRIT]) : null }, 1, { live: true })
    return made
  }

  it('ranks a build on its card weapon, a matched weapon, or the best weapon', () => {
    const { store } = board(true)
    const cases: Array<[string | null, number]> = [[String(SIG), SIG], ['21010021', CRIT], ['21010022', CRIT], ['21010023', ALT], [null, ALT]]
    cases.forEach(([weapon, expected], index) => {
      const { local } = placeWith(store, weapon, index + 1, 10 + index)
      scoreAll(store, local, 20 + index)
      expect(rankedWeapon(store, local)).toBe(expected)
      // the build's best team for that weapon
      expect(store.ruleset(1)!.cells.get(store.job(1, local)!.best_cell!)!.teamId).toBe('a')
    })
    // the board ranks by the ranked cell's score
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.score)).toEqual([110, 110, 105, 105, 100])
  })

  it('returns the cells off a build\'s ranked weapons, which its job scores lean', () => {
    const { store } = board(true)
    const cellsOn = (weapons: number[]) => new Set([...store.ruleset(1)!.cells.values()].filter((cell) => weapons.includes(cell.weaponId))
      .map((cell) => cell.cell))
    const off = (weapon: string | null, salt: number) => store.jobs.offWeaponCells(1, store.build(placeWith(store, weapon, salt, 10 + salt).local)!.snap)
    expect(off(String(SIG), 1)).toEqual(cellsOn([ALT, CRIT]))
    expect(off('21010022', 2)).toEqual(cellsOn([ALT]))
    // a card ranked on every weapon has none off the board
    expect(off('21010023', 3)).toEqual(new Set())
    expect(off(null, 4)).toEqual(new Set())
  })

  it('ranks scored builds again when the match arrives', () => {
    const { store, sql } = board(false)
    const { local } = placeWith(store, '21010021', 1, 10)
    scoreAll(store, local, 11)
    expect(rankedWeapon(store, local)).toBe(ALT)
    store.catalog.setWeaponMatch(1, matchWeapons(CATALOG, [SIG, ALT, CRIT]))
    expect(store.entries.rankPending()).toBe(true)
    while (store.entries.rankSlice(1)) { /* one build per step */ }
    expect(store.entries.rankPending()).toBe(false)
    expect(rankedWeapon(store, local)).toBe(CRIT)
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.score)).toEqual([105])
    // an unchanged match starts no walk
    store.catalog.setWeaponMatch(1, matchWeapons(CATALOG, [SIG, ALT, CRIT]))
    expect(store.entries.rankPending()).toBe(false)
    expect(sql.first<{ v: string }>(`SELECT v FROM meta WHERE k = 'weapon_match_1'`)).toBeTruthy()
  })

  it('ranks every scored build again on a board with an older rule version', () => {
    const { store, sql } = board(true)
    // a board without a recorded rule: a build showing the signature weapon is ranked on the best weapon
    const { local } = placeWith(store, null, 1, 10)
    scoreAll(store, local, 11)
    expect(rankedWeapon(store, local)).toBe(ALT)
    const snapshot = unpackSnapshot(store.build(local)!.snap)
    snapshot.weapon = { id: String(SIG), level: 90 }
    sql.run(`UPDATE builds SET snap = ? WHERE id = ?`, packSnapshot(snapshot), local)
    sql.run(`DELETE FROM meta WHERE k = 'rank_rule'`)
    const reopened = new BoardStore(sql, store.resonator)
    expect(reopened.entries.rankPending()).toBe(true)
    while (reopened.entries.rankSlice(100)) { /* walk */ }
    expect(rankedWeapon(reopened, local)).toBe(SIG)
    expect(page(reopened, { offset: 0, limit: 10 })!.rows.map((row) => row.score)).toEqual([100])
  })
})
