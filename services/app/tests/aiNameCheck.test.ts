/*
  Author: Runor Ewhro
  description: checks the second read of a doubted player name (leaderboard/features/read/nameCheck.ts) on the ai
               check runner (platform/ai): a confirmed name opens no report only when the check is on, a missed name
               is filled only when two fresh checks agree, a disagreement leaves a suggestion for staff, and without
               the binding, with the check off or over its budget, the work goes to people.
*/

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BuildReadResult, ReadFlag } from '@lb/contract/read'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { ingestSubmission } from '../src/leaderboard/features/read/ingest.ts'
import { setAiModeStatement } from '../src/platform/db/aiChecks.ts'
import type { AiMode } from '../src/platform/shared/ai.ts'
import { AI_TASK_DEFS } from '../src/platform/ai/tasks.ts'
import { call, env, pngOf, setUpAccountHarness, settle } from './accountHarness.ts'

setUpAccountHarness()

let cards = 0
beforeAll(() => {
  const harnessFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith(`https://${env.KURO_CARD_HOST}/`)) return harnessFetch(input, init)
    return new Response(pngOf(1920, 1080), { headers: { 'last-modified': new Date().toUTCString() } })
  })
})

// a model that answers each call with the next of `answers`, counting its calls
let answers: string[] = []
let calls = 0
const model = { run: async () => ({ choices: [{ message: { content: answers[Math.min(calls++, answers.length - 1)] } }], usage: { neurons: 40 } }) }
beforeEach(() => { answers = []; calls = 0; env.AI = model })

const setMode = (mode: AiMode) => setAiModeStatement(env.DB, 'card_name', mode, Date.now()).run()

async function sendCard(): Promise<string> {
  const name = (++cards + 1000).toString(16).padStart(40, '0')
  const sent = await call('POST', '/cards', { body: { input: name, turnstileToken: 'ok' } })
  expect(sent.status).toBe(202)
  env.READ_QUEUE.take()
  return sent.body.cardId as string
}

let uids = 0
// each card is a new player, so no stored name decides anything; `strip` is the name line the reader cut out
const accepted = (name: string | null, flags: ReadFlag[], strip = `strip-${cards}`): BuildReadResult => {
  const uid = String(600000000 + ++uids)
  const snapshot: BuildSnapshot = { v: 1, gameVer: 'test', uid, name,
    resonator: { id: '1108', level: 90, sequence: 0, skillLevels: { normalAttack: 10 } }, weapon: { id: '21020086', level: 90 },
    echoes: [{ slot: 0, id: '6000000', set: 0, mainEcho: true, main: { primary: { key: 'critDmg', value: 44 }, secondary: { key: 'atkFlat', value: 150 } },
      substats: { critRate: 7.5 } }] }
  return { parserVer: 'p1', outcome: 'ok', uid, resonatorId: '1108', snapshot, ms: 0, evidence: { name: btoa(strip) },
    confidence: { frameScore: 1, botFrame: true, uidAgreed: true, resonatorCandidates: [], echoes: [], issues: [], flags } } as BuildReadResult
}

async function read(result: BuildReadResult) {
  const cardId = await sendCard()
  const outcome = await ingestSubmission(env, cardId, { now: Date.now(), reader: async () => result, sessionUids: [] })
  await settle()
  return { cardId, outcome }
}

type Report = { status: string; suggestion: string | null }
const reportsOf = (cardId: string) => env.DB.sqlite.prepare('SELECT status, suggestion FROM reports WHERE card_id = ?').all(cardId) as Report[]
const shownName = (uid: string) => (env.DB.sqlite.prepare('SELECT last_name FROM players WHERE uid = ?').get(uid) as { last_name: string | null }).last_name
const suggestionOf = (cardId: string) => JSON.parse(reportsOf(cardId)[0]?.suggestion ?? 'null')

describe('the name check', () => {
  it('confirms a doubted name only when on, and leaves its reading on the report in shadow', async () => {
    answers = ['西西']
    const shadow = await read(accepted('西西', ['name_unconfirmed']))
    expect(suggestionOf(shadow.cardId)).toEqual({ name: '西西', agrees: true })
    await setMode('on')
    const on = await read(accepted('西西', ['name_unconfirmed']))
    expect(reportsOf(on.cardId)).toEqual([])
    await setMode('shadow')
  })

  it('leaves a disagreement to staff with the check\'s reading', async () => {
    await setMode('on')
    answers = ['屯屯鼠']
    const { cardId } = await read(accepted('屯屯買', ['name_unconfirmed']))
    expect(reportsOf(cardId)).toMatchObject([{ status: 'open' }])
    expect(suggestionOf(cardId)).toEqual({ name: '屯屯鼠', agrees: false })
    await setMode('shadow')
  })

  it('fills a missed name only when two fresh checks read it the same', async () => {
    await setMode('on')
    answers = ['神威', '神威']
    const same = await read(accepted(null, ['name_unread']))
    expect(calls).toBe(2)
    expect(shownName((same.outcome as { uid: string }).uid)).toBe('神威')
    expect(reportsOf(same.cardId)).toEqual([])
    calls = 0
    answers = ['以撒', '以撤']
    const differ = await read(accepted(null, ['name_unread']))
    expect(shownName((differ.outcome as { uid: string }).uid)).toBeNull()
    expect(suggestionOf(differ.cardId)).toEqual({ name: '以撒', agrees: false })
    await setMode('shadow')
  })

  it('reuses the answer for a strip it has read, and makes no call without a doubt or for a blank name', async () => {
    answers = ['安噗']
    await read(accepted('安噗', ['name_edge'], 'same-strip'))
    await read(accepted('安噗', ['name_edge'], 'same-strip'))
    expect(calls).toBe(1)
    await read(accepted('Clean', []))
    await read(accepted(null, ['name_blank']))
    expect(calls).toBe(1)
  })

  it('leaves the work to people without the binding, when off and past its budget', async () => {
    env.AI = undefined
    const unbound = await read(accepted('小李', ['name_unconfirmed']))
    expect(suggestionOf(unbound.cardId)).toBeNull()
    env.AI = model
    await setMode('off')
    const off = await read(accepted('小李', ['name_unconfirmed']))
    expect(calls).toBe(0)
    expect(reportsOf(off.cardId)).toMatchObject([{ status: 'open', suggestion: null }])
    await setMode('shadow')
    env.DB.sqlite.prepare(`INSERT INTO ai_checks (id, task, subject_kind, subject_id, input_sha256, model, prompt_ver, mode, neurons, at)
      VALUES ('spent', 'card_name', 'card', 'x', 'x', 'm', 'v', 'shadow', ?, ?)`).run(AI_TASK_DEFS.card_name.dailyNeurons, Date.now())
    const spent = await read(accepted('小李', ['name_unconfirmed'], 'unseen-strip'))
    expect(calls).toBe(0)
    expect(reportsOf(spent.cardId)).toMatchObject([{ status: 'open', suggestion: null }])
  })
})
