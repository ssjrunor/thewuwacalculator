/*
  Author: Runor Ewhro
  description: board rules one at a time: every build ranked as itself with the
               player's best sent to D1, the effects of hiding, deleting and
               ending a ruleset, results counting once per job, the notices a
               finish sends, detail staging, server filters and the score field,
               a rollout fan-out's reuse offers, and bulk send order.
*/

import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { BoardStore } from '../../src/board/store.ts'
import { nodeSql } from '../../src/board/sql.ts'
import { SCHEMA_VERSION } from '../../src/board/schema.ts'
import { writeScore } from '../../src/board/scorePack.ts'
import { cellRanks, field, page, standing } from '../../src/board/reads.ts'
import type { CellResult, OutboxOp } from '../../src/board/types.ts'
import { packSnapshot, unpackSnapshot } from '../../src/lib/snapshotPack.ts'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { facts, memoryBoard, rulesetDef, snapOf } from './support.ts'

const A = 500_000_001
const B = 600_000_002
const C = 700_000_003

function board() {
  const made = memoryBoard()
  made.store.installRuleset(rulesetDef(1), 1, { live: true })
  return made
}

function place(store: BoardStore, uid: number, salt: number, now: number, patch: { seq?: number } = {}) {
  const seq = patch.seq ?? 0
  return store.place({ uid, player: facts(uid), card: `c${uid}-${salt}`, snap: snapOf(uid, seq, salt), snapHash: `h${uid}-${salt}`, seq,
    drawnAt: now, owner: true, verified: true, now })
}

// scores every cell of a build's job on a ruleset: `score` on cell 0, lower on the rest
function score(store: BoardStore, local: number, value: number, now: number, rs = 1) {
  const job = store.job(rs, local)!
  const results: CellResult[] = [...store.ruleset(rs)!.cells.values()].map((cell) => ({
    rs, local, gen: job.gen, cell: cell.cell, status: 'ok', score: cell.cell === 0 ? value : value - 10 - cell.cell,
    damage: 1000, dpr: 5, flags: 0, reason: null, weapon: cell.weaponId, stats: null, detail: `{"cell":${cell.cell}}` }))
  return store.recordScores(results, now)
}

const ops = (store: BoardStore) => store.outbox(10_000).map((row) => row.op)
const notices = (store: BoardStore) => ops(store).filter((op): op is Extract<OutboxOp, { op: 'notify' }> => op.op === 'notify')

describe('board rules', () => {
  it('ranks every build of a player as itself, and sends D1 their best', () => {
    const { store } = board()
    const first = place(store, A, 1, 10).placement
    expect(first).toMatchObject({ active: true, repeated: false })
    const second = place(store, A, 2, 11).placement
    expect(second).toMatchObject({ active: true, repeated: false })
    score(store, second.local, 120, 12)
    score(store, first.local, 100, 13)
    expect([first.local, second.local].map((local) => store.build(local)!.state)).toEqual([0, 0])
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.local)).toEqual([second.local, first.local])
    expect(standing(store, second.local)).toMatchObject({ rank: 1, total: 2, score: 120 })
    expect(standing(store, first.local)).toMatchObject({ rank: 2, total: 2, score: 100 })
    // D1's standing: both kept, the best one active and listed
    expect(ops(store).filter((op) => op.op === 'player_board').at(-1)).toMatchObject({ uid: A, standing: 2, active: store.gbid(second.local),
      listed: store.gbid(second.local) })
    // the same card again is the build already stored
    expect(place(store, A, 2, 14).placement).toMatchObject({ local: second.local, active: true, repeated: true })
  })

  it('takes another card of a stored build as that build when only what scoring maxes differs', () => {
    const { store } = board()
    const first = place(store, A, 1, 10).placement
    let cards = 0
    const leveled = (patch: (snapshot: BuildSnapshot) => void) => {
      const snapshot = unpackSnapshot(snapOf(A, 0, 1))
      patch(snapshot)
      cards += 1
      return store.place({ uid: A, player: facts(A), card: `other-${cards}`, snap: packSnapshot(snapshot), snapHash: `other-${cards}`,
        seq: 0, drawnAt: 20, owner: true, verified: true, now: 20 }).placement
    }
    // skills, the resonator's level and the weapon's level are maxed in every scenario
    expect(leveled((s) => { s.resonator.skillLevels = { introSkill: 6 }; s.resonator.level = 80; s.weapon.level = 70 }))
      .toMatchObject({ local: first.local, repeated: true })
    // the weapon or an echo is a different build
    expect(leveled((s) => { s.weapon.id = '21010012' }).repeated).toBe(false)
    expect(leveled((s) => { s.echoes[1].substats = { critDmg: 12.6 } }).repeated).toBe(false)
  })

  it('matches a build whose echoes after the first are in another order', () => {
    const { store } = board()
    const first = place(store, A, 1, 10).placement
    const ordered = (order: number[], card: string) => {
      const snapshot = unpackSnapshot(snapOf(A, 0, 1))
      snapshot.echoes = order.map((from, slot) => ({ ...snapshot.echoes[from], slot, mainEcho: slot === 0 }))
      return store.place({ uid: A, player: facts(A), card, snap: packSnapshot(snapshot), snapHash: card, seq: 0, drawnAt: 20,
        owner: true, verified: true, now: 20 }).placement
    }
    expect(ordered([0, 4, 2, 1, 3], 'others')).toMatchObject({ local: first.local, repeated: true })
    expect(ordered([1, 0, 2, 3, 4], 'main').repeated).toBe(false)
  })

  it('replaces an unverified build\'s card, read and date with a matching verified card\'s', () => {
    const { store } = board()
    const from = (card: string, verified: boolean, now: number, patch: (snapshot: BuildSnapshot) => void = () => {}) => {
      const snapshot = unpackSnapshot(snapOf(A, 0, 1))
      patch(snapshot)
      return store.place({ uid: A, player: facts(A), card, snap: packSnapshot(snapshot), snapHash: card, seq: 0, drawnAt: now - 5,
        owner: true, verified, now })
    }
    const { local } = from('image', false, 10).placement
    score(store, local, 100, 11)
    expect(store.build(local)).toMatchObject({ card: 'image', drawn_at: 5, verified: 0 })
    // a card of another build leaves it unverified
    expect(from('other', true, 15, (s) => { s.echoes[1].substats = { critDmg: 12.6 } }).placement.repeated).toBe(false)
    expect(store.build(local)!.verified).toBe(0)

    const link = from('link', true, 20, (s) => { s.resonator.level = 80; s.echoes.reverse().forEach((echo) => { if (echo.slot) echo.slot = 5 - echo.slot }) })
    expect(link).toMatchObject({ placement: { local, repeated: true }, jobs: [] })
    expect(store.build(local)).toMatchObject({ card: 'link', snap_h: 'link', drawn_at: 15, created_at: 10, last_seen_at: 20, verified: 1 })
    expect(unpackSnapshot(store.build(local)!.snap).resonator.level).toBe(80)
    expect(standing(store, local)).toMatchObject({ rank: 1, score: 100 })

    // an unverified card of a verified build changes neither its card nor its read
    expect(from('image-2', false, 30).placement).toMatchObject({ local, repeated: true })
    expect(store.build(local)).toMatchObject({ card: 'link', snap_h: 'link', drawn_at: 15, last_seen_at: 30, verified: 1 })
  })

  it('matches a re-read card to its own build when another build matches too', () => {
    const { store, sql } = board()
    const own = place(store, A, 1, 10).placement.local
    const twin = place(store, A, 2, 11).placement.local
    sql.run(`UPDATE builds SET snap = (SELECT snap FROM builds WHERE id = ?) WHERE id = ?`, own, twin)
    expect(place(store, A, 1, 12).placement).toMatchObject({ local: own, repeated: true })
  })

  it('takes a re-read of a build\'s own card as what that card shows, and staff fill-ins only over the snapshot they saw', () => {
    const { store } = board()
    const first = place(store, A, 1, 10).placement.local
    const reread = unpackSnapshot(snapOf(A, 0, 1))
    reread.resonator.level = 90
    reread.name = 'read again'
    expect(store.place({ uid: A, player: facts(A), card: `c${A}-1`, snap: packSnapshot(reread), snapHash: 'reread', seq: 0, drawnAt: 10,
      owner: false, verified: true, now: 20 }).placement).toMatchObject({ local: first, repeated: true })
    expect(unpackSnapshot(store.build(first)!.snap)).toMatchObject({ name: 'read again', resonator: { level: 90 } })
    // another card of the build leaves the build's own read unchanged
    const other = unpackSnapshot(snapOf(A, 0, 1))
    other.resonator.level = 70
    store.place({ uid: A, player: facts(A), card: 'other', snap: packSnapshot(other), snapHash: 'other', seq: 0, drawnAt: 30, owner: true, verified: true, now: 30 })
    expect(store.build(first)!.snap_h).toBe('reread')

    const filled = structuredClone(reread)
    filled.weapon.level = 90
    expect(store.editSnapshot(first, packSnapshot(filled), 'filled', 'stale', 'account:staff', ['weaponLevel'], 40)).toBe(false)
    expect(store.editSnapshot(first, packSnapshot(filled), 'filled', 'reread', 'account:staff', ['weaponLevel'], 40)).toBe(true)
    expect(unpackSnapshot(store.build(first)!.snap).weapon.level).toBe(90)
  })

  it('takes a hidden or deleted build off the board and leaves the player\'s others where they were', () => {
    const { store } = board()
    const one = place(store, A, 1, 10).placement.local
    const two = place(store, A, 2, 11).placement.local
    score(store, one, 130, 12)
    score(store, two, 110, 13)
    store.setOwnerHidden(one, A, true, 14)
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.local)).toEqual([two])
    // D1's best listed build is the one still shown; the best kept is the hidden one
    expect(ops(store).filter((op) => op.op === 'player_board').at(-1)).toMatchObject({ active: store.gbid(one), listed: store.gbid(two) })
    store.setOwnerHidden(one, A, false, 15)
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.local)).toEqual([one, two])
    store.endBuild(one, 'deleted', 'uid', 16)
    expect(store.build(one)!.state).toBe(2)
    expect(store.build(two)!.state).toBe(0)
    expect(store.job(1, one)).toBeNull()
    expect(page(store, { offset: 0, limit: 10 })!.rows.map((row) => row.local)).toEqual([two])
    expect(ops(store)).toContainEqual({ op: 'build_gone', gbid: store.gbid(one) })
  })

  it('drops a ruleset\'s tables when another goes live', () => {
    const { store } = board()
    const builds = [[A, 100], [B, 100], [C, 90]].map(([uid, value], index) => {
      const local = place(store, uid, 1, 10 + index).placement.local
      score(store, local, value, 20 + index)
      return local
    })
    store.installRuleset(rulesetDef(2), 30)
    store.goLive(2, 31)
    expect(builds.map((local) => store.build(local)!.state)).toEqual([0, 0, 0])
    expect(store.ruleset(1)).toBeUndefined()
    expect(store.sql.first(`SELECT name FROM sqlite_master WHERE name = 'e1'`)).toBeNull()
  })

  it('sends D1 nothing for a rollout that leaves every standing as it was, and stores no event of its jobs', () => {
    const { store } = board()
    const a = place(store, A, 1, 10).placement.local
    const b = place(store, B, 1, 11).placement.local
    score(store, a, 100, 12)
    score(store, b, 90, 13)
    store.outboxApplied(store.outbox(10_000).at(-1)!.seq)
    const events = store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM events`)!.n
    store.installRuleset(rulesetDef(2), 20)
    while (store.fanOutSlice(2, 100, 21).orders.length) { /* every build's job on 2 */ }
    score(store, a, 100, 22, 2)
    score(store, b, 90, 23, 2)
    // scoring on a rolling ruleset: no standing, upload or summary changes, and no event row is written
    expect(ops(store)).toEqual([])
    expect(store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM events`)!.n).toBe(events)
    // its entries wait for the walk: written once (the alarm's steps), and only then is the ruleset settled
    expect([store.ruleset(2) && store.rulesetSettled(2), store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM e2`)!.n]).toEqual([false, 0])
    expect(store.endDeferrals()).toEqual([2])
    expect(store.rebuildEntries()).toBe(true)
    expect(store.rulesetSettled(2)).toBe(true)
    expect(store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM e2`)!.n).toBe(store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM e1`)!.n)
    // going live rechecks every player's best build; each is unchanged, so D1 receives only the board's new ruleset
    store.goLive(2, 30)
    expect(ops(store).map((op) => op.op)).toEqual(['board'])
    // the owner hides their build, which changes its upload and standing, and both are sent
    store.outboxApplied(store.outbox(10_000).at(-1)!.seq)
    store.setOwnerHidden(b, B, true, 31)
    expect(ops(store).map((op) => op.op).sort()).toEqual(['board', 'player_board', 'upload'])
  })

  it('offers no old score on a scenario its sample check found scoring differently', () => {
    const { store } = board()
    const local = place(store, A, 1, 10).placement.local
    score(store, local, 100, 11)
    const def = { ...rulesetDef(2), reuseFrom: 1 }
    def.cells = def.cells.map((cell) => ({ ...cell, reuse: cell.teamKey !== 'b' }))
    store.installRuleset(def, 20)
    const [order] = store.fanOutSlice(2, 10, 21).orders
    expect(order.reuse!.old.map((cell) => cell.key.split(':')[1])).toEqual(['a', 'a', 'c', 'c'])
    expect(order.cells).toHaveLength(6)
    // the flag persists across store instances: a board woken again reads it from its cells
    expect(new BoardStore(store.sql, 1506).ruleset(2)!.cells.get(2)!.reuse).toBe(false)
  })

  it('reads the earlier object for a job a rollout kept whole, follows it down a chain, and frees it once no job reads it', () => {
    const { store } = board()
    const local = place(store, A, 1, 10).placement.local
    score(store, local, 100, 11)
    for (const pending of store.pendingDetail()) store.detailWritten(pending.rs, pending.local, pending.gen, 12)
    // every cell reused: the job has no detail and names the object it reads
    const keepAll = (rs: number, now: number, from: string) => {
      const job = store.job(rs, local)!
      return store.recordScores(store.scores(rs - 1, local).map((row) => ({ rs, local, gen: job.gen, cell: row.cell, status: 'ok' as const,
        score: row.q! / 10_000, damage: row.damage, dpr: row.dpr, flags: 0, reason: null, weapon: 21010011, stats: null, detail: null,
        detailFrom: from })), now)
    }
    store.installRuleset({ ...rulesetDef(2), reuseFrom: 1 }, 20)
    const [order] = store.fanOutSlice(2, 10, 21).orders
    expect(order.reuse).toMatchObject({ fromId: 'rs-1', detailId: 'rs-1' })
    expect(keepAll(2, 22, 'rs-1').finished).toHaveLength(1)
    expect(store.job(2, local)).toMatchObject({ detail_from: 1, detail_at: 22 })
    expect(store.pendingDetail()).toEqual([])
    store.goLive(2, 23)
    expect(store.detailIdOf(2, local)).toBe('rs-1')
    // ruleset 1 ended: its objects are queued for deletion, except this build's while a job reads it
    expect(store.detailPurges()).toEqual(['rs-1'])
    expect([...store.detailReaders('rs-1', [local, local + 1])]).toEqual([local])
    store.detailPurged('rs-1')
    // the next rollout reuses from 2, and its offer reads 1's object
    store.installRuleset({ ...rulesetDef(3), reuseFrom: 2 }, 30)
    expect(store.fanOutSlice(3, 10, 31).orders[0].reuse).toMatchObject({ fromId: 'rs-2', detailId: 'rs-1' })
    // scored again with its own object; once 2 ends, 1's objects have no readers and 1's purge runs again
    score(store, local, 101, 32, 3)
    expect(store.job(3, local)).toMatchObject({ detail_from: null, detail_at: null })
    store.goLive(3, 33)
    expect(store.detailPurges().sort()).toEqual(['rs-1', 'rs-2'])
    expect([...store.detailReaders('rs-1', [local])]).toEqual([])
  })

  it('counts a result once per job: a repeat leaves the stored result, a later ok replaces a failure, and an old job\'s result is stale', () => {
    const { store } = board()
    const local = place(store, A, 1, 10).placement.local
    const gen = store.job(1, local)!.gen
    const cell = (status: 'ok' | 'error', value: number | null, g = gen): CellResult => ({ rs: 1, local, gen: g, cell: 0, status, score: value,
      damage: value == null ? null : 1, dpr: null, flags: 0, reason: status === 'error' ? 'boom' : null, weapon: 21010011, stats: null, detail: null })
    expect(store.recordScores([cell('error', null)], 11).acks).toEqual(['counted'])
    expect(store.recordScores([cell('error', null)], 12).acks).toEqual(['kept'])
    expect(store.recordScores([cell('ok', 90)], 13).acks).toEqual(['upgraded'])
    expect(store.recordScores([cell('ok', 95)], 14).acks).toEqual(['kept'])
    expect(store.job(1, local)!.done).toBe(1)
    expect(store.reasonText(store.scores(1, local)[0].reason)).toBeNull()
    const order = store.restartJob(1, local, 'bulk', 15)!
    expect(order.gen).not.toBe(gen)
    expect(order.cells).toHaveLength(6)
    expect(store.recordScores([cell('ok', 99)], 16).acks).toEqual(['stale'])
    expect(store.recordScores([{ ...cell('ok', 99), rs: 7 }], 16).acks).toEqual(['stale'])
  })

  it('notifies the player whose #1 was taken, and the owner of a build\'s first score', () => {
    const { store } = board()
    const a = place(store, A, 1, 10).placement.local
    score(store, a, 100, 11)
    expect(notices(store)).toEqual([expect.objectContaining({ kind: 'scored', uid: A, data: expect.objectContaining({ rank: 1, total: 1, score: 100 }) })])
    store.outboxApplied(store.outbox(1)[0] ? Number.MAX_SAFE_INTEGER : 0)
    const b = place(store, B, 1, 12).placement.local
    score(store, b, 101, 13)
    expect(notices(store).map((op) => [op.kind, op.uid])).toEqual([['dethroned', A], ['scored', B]])
    // a tie for #1 dethrones nobody
    store.outboxApplied(Number.MAX_SAFE_INTEGER)
    const c = place(store, C, 1, 14).placement.local
    score(store, c, 101, 15)
    expect(notices(store).map((op) => op.kind)).toEqual(['scored'])
    expect(cellRanks(store, 1, c).get(0)).toEqual({ rank: 1, total: 3 })
  })

  it('reports each touched player\'s standing and the board top in its outbox', () => {
    const { store } = board()
    const a = place(store, A, 1, 10).placement.local
    expect(ops(store)).toContainEqual({ op: 'player_board', uid: A, standing: 1, active: store.gbid(a), listed: null, listedAt: null, seq: 0 })
    score(store, a, 100, 11)
    const last = ops(store).filter((op) => op.op === 'board').at(-1)
    expect(last).toMatchObject({ op: 'board', rulesetId: 'rs-1', total: 1, top: [store.gbid(a)], topQ: 1_000_000,
      head: { rank: 1, local: a, uid: A, score: 100 } })
    expect(ops(store)).toContainEqual({ op: 'player_board', uid: A, standing: 1, active: store.gbid(a), listed: store.gbid(a), listedAt: 10, seq: 0 })
    // ops are sent in order and dropped once applied
    const seqs = store.outbox(10_000).map((row) => row.seq)
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y))
    store.outboxApplied(seqs.at(-1)!)
    expect(store.outbox()).toEqual([])
    // the first row is part of the summary: renaming the player holding it sends the summary again
    store.syncPlayer(facts(A, { name: 'Renamed', ver: 2 }))
    expect(ops(store).filter((op) => op.op === 'board')).toMatchObject([{ head: { local: a, name: 'Renamed' } }])
    // with nothing changed, upkeep's check sends nothing
    store.outboxApplied(store.outbox(10_000).at(-1)!.seq)
    store.resummarize()
    expect(ops(store)).toEqual([])
  })

  it('numbers each op with an unused seq after the outbox drains', () => {
    // d1 treats a batch whose first seq it has seen as a replay (projections.ts board_sync), so a reused seq loses
    // ops
    const { store } = board()
    place(store, A, 1, 10)
    const first = store.outbox(10_000).map((row) => row.seq)
    store.outboxApplied(first.at(-1)!)
    place(store, B, 2, 11)
    const next = store.outbox(10_000).map((row) => row.seq)
    expect(next.length).toBeGreaterThan(0)
    expect(Math.min(...next)).toBeGreaterThan(Math.max(...first))
  })

  it('stages a finished job\'s detail until its object is written', () => {
    const { store } = board()
    const local = place(store, A, 1, 10).placement.local
    const { finished } = score(store, local, 100, 11)
    expect(finished).toEqual([{ rs: 1, local, gen: store.job(1, local)!.gen }])
    expect(store.pendingDetail()).toEqual(finished)
    expect(store.stagedDetail(1, local).get(3)).toBe('{"cell":3}')
    store.detailWritten(1, local, finished[0].gen, 12)
    expect(store.pendingDetail()).toEqual([])
    expect(store.stagedDetail(1, local).size).toBe(0)
  })

  it('omits a hidden uid from server filters and lists an anonymous player\'s server', () => {
    const { store } = board()
    const a = place(store, A, 1, 10).placement.local
    const b = place(store, B, 1, 11).placement.local
    score(store, a, 100, 12)
    score(store, b, 90, 13)
    const region = (uid: number) => 1 + (uid % 5)
    const byServer = (uid: number) => page(store, { filter: { seq: null, region: region(uid) }, offset: 0, limit: 5 })!.rows.map((row) => row.local)
    expect(byServer(A)).toEqual([a])
    store.syncPlayer(facts(A, { hideUid: true, ver: 2 }))
    expect(byServer(A)).toEqual([])
    store.syncPlayer(facts(A, { hideUid: true, masked: true, ver: 3 }))
    expect(byServer(A)).toEqual([a])
    // an older player row from D1 changes nothing
    store.syncPlayer(facts(A, { unlisted: true, ver: 2 }))
    expect(byServer(A)).toEqual([a])
    store.syncPlayer(facts(A, { unlisted: true, ver: 4 }))
    expect(page(store, { offset: 0, limit: 5 })!.rows.map((row) => row.local)).toEqual([b])
  })

  it('draws the score field exactly on a small board and to a bucket\'s width on a big one', () => {
    const { store } = board()
    for (let index = 0; index < 700; index += 1) {
      const uid = 100_000_000 + index
      const local = place(store, uid, 1, 10).placement.local
      score(store, local, 50 + (index % 97) * 1.3, 11)
    }
    const values = page(store, { offset: 0, limit: 700 })!.rows.map((row) => row.score)
    const drawn = field(store, 1)
    expect(drawn).toHaveLength(480)
    drawn.forEach((value, point) => {
      const exact = values[Math.round(point * (values.length - 1) / 479)]
      expect(Math.abs(value - exact)).toBeLessThanOrEqual(0.1024)
    })
    const small = memoryBoard().store
    small.installRuleset(rulesetDef(1), 1, { live: true })
    const local = place(small, A, 1, 10).placement.local
    score(small, local, 77.25, 11)
    expect(field(small, 1)).toEqual([77.25])
  })

  it('offers a rollout\'s fan-out the old scores of the scenarios both rulesets score, and only while its job is fresh', () => {
    const { store } = board()
    const local = place(store, A, 1, 10).placement.local
    score(store, local, 100, 11)
    // an error row is not offered and is scored again
    const errored = writeScore(store.scoreBlob(1, local)!, { ...store.scoreOf(1, local, 5)!, status: 2, q: null })
    store.sql.run(`UPDATE s1 SET cells = ? WHERE build = ?`, errored, local)
    // the next ruleset drops team c and adds team d
    store.installRuleset({ ...rulesetDef(2, { teams: ['a', 'b', 'd'] }), reuseFrom: 1 }, 20)
    const [order] = store.fanOutSlice(2, 10, 21).orders
    expect(order.reuse!.from).toBe(1)
    expect(order.reuse!.fromId).toBe('rs-1')
    expect(order.reuse!.old.map((cell) => [cell.key.split(':')[1], cell.score])).toEqual([['a', 100], ['a', 89], ['b', 88], ['b', 87]])
    expect(order.cells).toHaveLength(6)
    // once any of the job's cells is in, an order is plain cells
    store.recordScores([{ rs: 2, local, gen: order.gen, cell: 0, status: 'ok', score: 100, damage: 1000, dpr: 5, flags: 0, reason: null,
      weapon: 21010011, stats: null, detail: null }], 22)
    store.sql.run(`UPDATE j2 SET sent_at = NULL WHERE build = ?`, local)
    expect(store.unsentOrders().map((entry) => entry.reuse)).toEqual([undefined])
    // a ruleset installed without reuse offers nothing
    const plain = memoryBoard().store
    plain.installRuleset(rulesetDef(1), 1, { live: true })
    const other = place(plain, B, 1, 10).placement.local
    score(plain, other, 90, 11)
    plain.installRuleset(rulesetDef(2), 20)
    expect(plain.fanOutSlice(2, 10, 21).orders[0].reuse).toBeUndefined()
  })

  it('sends bulk work slowest scenario first, by what each key cost on any ruleset, and a new upload in team order', () => {
    const { store } = board()
    const ms = [5, 900, 40, 0, 300, 10]
    ms.forEach((value, cell) => store.sql.run(`INSERT INTO timings (at, rs, cell, lane, runner, status, ms) VALUES (?, 1, ?, 'bulk', 'node', 0, ?)`,
      Date.now(), cell, value))
    const upload = place(store, A, 1, 10)
    expect(upload.jobs[0].cells.map((cell) => cell.cell)).toEqual([0, 1, 2, 3, 4, 5])
    const order = store.restartJob(1, upload.placement.local, 'bulk', 11)!
    expect(order.cells.map((cell) => cell.cell)).toEqual([1, 4, 2, 5, 0, 3])
  })

  it('queues an ended ruleset\'s detail objects for deletion until they are gone', () => {
    const { store } = board()
    store.installRuleset(rulesetDef(2), 20)
    store.cancelRuleset(2, 21)
    expect(store.detailPurges()).toEqual(['rs-2'])
    store.goLive(store.installRuleset(rulesetDef(3), 22).rs, 23)
    expect(store.detailPurges()).toEqual(['rs-2', 'rs-1'])
    store.detailPurged('rs-2')
    expect(store.detailPurges()).toEqual(['rs-1'])
  })

  it('refuses a board older than the oldest migratable schema', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID; INSERT INTO meta VALUES ('schema', 6), ('resonator', 1506)`)
    expect(() => new BoardStore(nodeSql(db), 1506)).toThrow(/schema 6/)
  })

  it('marks the builds of a schema 7 board verified', () => {
    const { sql, store } = board()
    const { local } = place(store, A, 1, 10).placement
    sql.run(`ALTER TABLE builds DROP COLUMN verified`)
    sql.run(`UPDATE meta SET v = 7 WHERE k = 'schema'`)
    const migrated = new BoardStore(sql, 1506)
    expect(migrated.meta('schema')).toBe(SCHEMA_VERSION)
    expect(migrated.build(local)!.verified).toBe(1)
  })

  it('leaves a board at the current schema as it is', () => {
    const { sql } = board()
    expect(new BoardStore(sql, 1506).meta('schema')).toBe(SCHEMA_VERSION)
  })

  it('refuses storage that belongs to another resonator', () => {
    const { sql } = board()
    expect(() => new BoardStore(sql, 1102)).toThrow(/resonator 1506/)
  })
})
