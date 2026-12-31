/*
  Author: Runor Ewhro
  description: checks the automatic read reports that settle without staff: a uid filled from the submitter's own uid
               or the one stored player with the card's name, a later clean card closing name doubts, and a newer
               reader closing the doubts it no longer has, with a probe read starting the re-read of reported cards.
*/

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { BUILD_PARSER_VER } from '@lb/parser-version'
import type { BuildReadResult, ReadFlag, ReadReview } from '@lb/contract/read'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { fillUid, ingestSubmission, uidNeighbours } from '../src/leaderboard/features/read/ingest.ts'
import { rereadReportedCards } from '../src/leaderboard/features/read/rereads.ts'
import { noteReaderVersion } from '../src/leaderboard/features/read/readerVersion.ts'
import { A, B, C, call, env, pngOf, seedPlayer, setUpAccountHarness, settle } from './accountHarness.ts'

setUpAccountHarness()

// when kuro drew each card, by its 40-hex name
const drawn = new Map<string, number>()
let cards = 0
beforeAll(() => {
  const harnessFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith(`https://${env.KURO_CARD_HOST}/`)) return harnessFetch(input, init)
    const name = url.split('/').pop()!.split('.')[0]
    return new Response(pngOf(1920, 1080), { headers: { 'last-modified': new Date(drawn.get(name) ?? Date.now()).toUTCString() } })
  })
})

// a kuro card sent by link, drawn `ago` ms before now; returns its card id
async function sendCard(ago = 0): Promise<string> {
  const name = (++cards).toString(16).padStart(40, '0')
  drawn.set(name, Date.now() - ago)
  const sent = await call('POST', '/cards', { body: { input: name, turnstileToken: 'ok' } })
  expect(sent.status).toBe(202)
  env.READ_QUEUE.take()
  return sent.body.cardId as string
}

// `critRate` tells builds apart: a card with the same stats is a repeat of the stored build
const snapshotOf = (uid: string, name: string | null, critRate = 7.5): BuildSnapshot => ({ v: 1, gameVer: 'test', uid, name,
  resonator: { id: '1108', level: 90, sequence: 0, skillLevels: { normalAttack: 10 } }, weapon: { id: '21020086', level: 90 },
  echoes: [{ slot: 0, id: '6000000', set: 0, mainEcho: true, main: { primary: { key: 'critDmg', value: 44 }, secondary: { key: 'atkFlat', value: 150 } },
    substats: { critRate } }] })

const confidence = (issues: string[], flags: ReadFlag[], review: ReadReview[]) => ({ frameScore: 1, botFrame: true, uidAgreed: !issues.length,
  resonatorCandidates: [], echoes: [], issues, ...(flags.length ? { flags } : {}), ...(review.length ? { review } : {}) })

// a read refused for its uid alone, with `best` as the best uid read
const uidRefused = (best: string, name: string | null, flags: ReadFlag[] = [], parserVer = 'p1'): BuildReadResult => ({ parserVer,
  outcome: 'uid_unreadable', uid: null, resonatorId: '1108', snapshot: null, awaitingUid: snapshotOf(best, name),
  confidence: confidence(['uid_unverified'], flags, []), ms: 0 }) as BuildReadResult

const accepted = (uid: string, name: string | null, { flags = [], review = [], parserVer = 'p1', critRate = 7.5 }:
  { flags?: ReadFlag[]; review?: ReadReview[]; parserVer?: string; critRate?: number } = {}): BuildReadResult => ({ parserVer, outcome: 'ok', uid,
  resonatorId: '1108', snapshot: snapshotOf(uid, name, critRate), confidence: confidence([], flags, review), ms: 0 }) as BuildReadResult

async function read(cardId: string, result: BuildReadResult, sessionUids: string[] = []) {
  const outcome = await ingestSubmission(env, cardId, { now: Date.now(), reader: async () => result, sessionUids })
  await settle()
  return outcome
}

type Row = { status: string; checks: string | null; build_id: string | null }
const reportsOf = (cardId: string) => env.DB.sqlite.prepare('SELECT status, checks, build_id FROM reports WHERE card_id = ? ORDER BY created_at')
  .all(cardId) as Row[]
const checksOf = (row: Row) => JSON.parse(row.checks ?? '[]') as string[]

describe('uid fill', () => {
  it('lists the uids one digit from a read', () => {
    const near = uidNeighbours('500000007')
    expect(near).toContain('500000001')
    expect(near).toContain('500000007')
    expect(near).not.toContain('500000011')
    expect(uidNeighbours('50000001')).toContain(A)
    expect(uidNeighbours('5000000017')).toContain(A)
    expect(uidNeighbours('')).toEqual([])
    expect(uidNeighbours('5000')).toEqual([])
  })

  it("places a card under the submitter's uid one digit from the read", async () => {
    const cardId = await sendCard()
    const outcome = await read(cardId, uidRefused('500000007', 'xuri'), [A])
    expect(outcome).toMatchObject({ kind: 'placed', uid: A })
    expect(reportsOf(cardId)).toEqual([])
    expect(env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'card.uid_filled' AND subject_id = ?`).get(cardId))
      .toEqual({ n: 1 })
  })

  it('places a card under the one stored player with its name', async () => {
    await seedPlayer(B, 'xuri', 50)
    const cardId = await sendCard()
    expect(await read(cardId, uidRefused('500000008', 'xuri'))).toMatchObject({ kind: 'placed', uid: B })
  })

  it('refuses a card when two uids qualify, or the name is in doubt', async () => {
    await seedPlayer(B, 'xuri', 50)
    await seedPlayer(C, 'xuri', 40)
    const both = await sendCard()
    expect(await read(both, uidRefused('500000008', 'xuri'))).toMatchObject({ kind: 'rejected', reason: 'uid_unreadable' })
    expect(reportsOf(both).map(checksOf)).toEqual([['uid']])
    expect(await fillUid(env.DB, snapshotOf('500000009', 'xuri'), [A, B], [])).toBeNull()
    expect(await fillUid(env.DB, snapshotOf('500000008', 'xuri'), [], ['name_edge'])).toBeNull()
    expect(await fillUid(env.DB, snapshotOf('500000077', 'xuri'), [], [])).toBeNull()
  })
})

describe('report settling', () => {
  it('opens no report for value corrections alone', async () => {
    const cardId = await sendCard()
    await read(cardId, accepted(A, 'xuri', { review: [{ slot: 0, key: 'critRate' }] }))
    expect(reportsOf(cardId)).toEqual([])
  })

  it('closes name doubts when a later card reads the name cleanly', async () => {
    const first = await sendCard(60_000)
    await read(first, accepted(A, 'Marmalade-', { flags: ['name_edge'] }))
    expect(reportsOf(first).map(checksOf)).toEqual([['name']])
    const mixed = await sendCard(30_000)
    await read(mixed, accepted(A, 'Marmalade~', { flags: ['name_edge', 'level_unread'], critRate: 8.1 }))
    expect(reportsOf(mixed).map(checksOf)).toEqual([['name', 'level']])

    const later = await sendCard()
    await read(later, accepted(A, 'Marmalade'))
    expect(reportsOf(first)).toMatchObject([{ status: 'resolved' }])
    // the other doubt stays for staff
    expect(reportsOf(mixed)).toMatchObject([{ status: 'open' }])
    expect(reportsOf(mixed).map(checksOf)).toEqual([['level']])
  })

  it('closes a doubt a newer reader clears, and leaves open one it raises again', async () => {
    const cardId = await sendCard()
    const flags: ReadFlag[] = ['skill_unread']
    await read(cardId, accepted(A, 'xuri', { flags }))
    expect(reportsOf(cardId).map(checksOf)).toEqual([['skill']])
    // a re-read with the same doubt files no second report
    await read(cardId, accepted(A, 'xuri', { flags, parserVer: 'p2' }))
    expect(reportsOf(cardId)).toMatchObject([{ status: 'open' }])
    await read(cardId, accepted(A, 'xuri', { parserVer: 'p3' }))
    expect(reportsOf(cardId)).toMatchObject([{ status: 'resolved' }])
  })

  it('closes the uid report when staff enter the uid', async () => {
    const cardId = await sendCard()
    await read(cardId, uidRefused('', 'zola'))
    expect(reportsOf(cardId)).toMatchObject([{ status: 'open' }])
    const placed = await call('POST', `/admin/cards/${cardId}/uid`, { admin: true, body: { uid: '612345678' } })
    expect(placed.status).toBe(200)
    await settle()
    expect(reportsOf(cardId)).toMatchObject([{ status: 'resolved', build_id: placed.body.buildId }])
  })

  it('reads reported cards again once the newer reader is live, once per version', async () => {
    const cardId = await sendCard()
    await read(cardId, uidRefused('', 'xuri'))
    expect(reportsOf(cardId)).toMatchObject([{ status: 'open' }])
    const other = await sendCard()
    await read(other, uidRefused('', 'yuno'))
    // before a read comes back from this api's reader version, each pass reads one reported card as a probe
    expect(await rereadReportedCards(env, Date.now())).toBe(1)
    expect(env.READ_QUEUE.take()).toEqual([{ cardId }])
    // an older reader answering leaves the version unseen and the next pass probes again
    await read(cardId, uidRefused('', 'xuri'))
    expect(await rereadReportedCards(env, Date.now())).toBe(1)
    expect(env.READ_QUEUE.take()).toEqual([{ cardId }])
    await read(cardId, uidRefused('', 'xuri'))
    await noteReaderVersion(env.DB, BUILD_PARSER_VER, Date.now())
    expect(await rereadReportedCards(env, Date.now())).toBe(2)
    expect(env.READ_QUEUE.take().map((message) => message.cardId)).toEqual([cardId, other])
    expect(await read(cardId, accepted(A, 'xuri', { parserVer: BUILD_PARSER_VER }))).toMatchObject({ kind: 'placed', uid: A })
    const [report] = reportsOf(cardId)
    expect(report.status).toBe('resolved')
    expect(report.build_id).toEqual(expect.any(String))
    expect(await rereadReportedCards(env, Date.now())).toBe(0)
  })
})
