/*
  Author: Runor Ewhro
  description: checks the stored program cache: programs are keyed by the running generator, the scenario's data
               units, and the scored seat's echoes reduced to the generator's reads, or the full echoes for an
               unshared key.
*/

import { describe, expect, it } from 'vitest'
import { programShelf, type RotationStore } from '@/engine/leaderboard'
import type { OpenedRuleset } from '@/engine/leaderboard/ruleset'
import type { InterpretedProgram } from '@/engine/rotationGen'

const PACKAGED = 'packaged-generator'

function memoryStore(): RotationStore & { keys: () => string[]; reads: number } {
  const entries = new Map<string, string>()
  const store = {
    reads: 0,
    async get(key: string) { store.reads += 1; return entries.get(key) ?? null },
    async put(key: string, text: string) { entries.set(key, text) },
    keys: () => [...entries.keys()],
  }
  return store
}

const ruleset = { units: async () => new Map([['shared:a.json', 'a1'], ['resonator:1506', 'r1']]), generatorSha: async () => PACKAGED } as
  unknown as OpenedRuleset

type Echo = { id: string; set: number; mainEcho: boolean; mainStats: { primary: { key: string; value: number }; secondary: { key: string; value: number } };
  substats: Record<string, number> }

const echo = (id: string, set: number, patch: Partial<Echo> = {}): Echo => ({ id, set, mainEcho: false,
  mainStats: { primary: { key: 'critDmg', value: 44 }, secondary: { key: 'atkFlat', value: 150 } }, substats: { critRate: 8.1 }, ...patch })

// the 1506 seat's echoes: a flagged main echo and a 3+2 split, unless patched
const echoes = (patch: (list: Echo[]) => void = () => undefined) => {
  const list = [echo('6000038', 7, { mainEcho: true }), echo('6000040', 7), echo('6000041', 7), echo('6000050', 9), echo('6000051', 9)]
  patch(list)
  return list
}

const scenarioOf = (seat: Echo[], id = 'ruleset-a:1506:t1:21050046') => ({ id, contextMemberId: 'm0', team: { members: [
  { id: 'm0', resonatorId: '1506', loadout: { weapon: { id: '21050046' }, echoes: seat } },
  { id: 'm1', resonatorId: '1102', loadout: { weapon: { id: '21010011' }, echoes: [] } },
] } }) as never

const plan = { team: [] } as never
const program = (made: string) => ({ initialOnFieldMemberId: 'm0', program: { made }, duration: 1, diagnostics: {} }) as unknown as InterpretedProgram

describe('the program shelf', () => {
  it('keys by the running generator, else the packaged one', async () => {
    const store = memoryStore()
    const scenario = scenarioOf(echoes())
    const key = (running: string | null) => programShelf(store, ruleset, running).keyOf(plan, scenario, true)
    expect(await key('old-generator')).not.toBe(await key('fixed-generator'))
    expect(await key(null)).toBe(await key(PACKAGED))
    const none = { units: async () => new Map(), generatorSha: async () => null } as unknown as OpenedRuleset
    expect(await programShelf(store, none, null).keyOf(plan, scenario, true)).toBeNull()
  })

  it('shares a key across builds that differ only in values the generator does not read', async () => {
    const shelf = programShelf(memoryStore(), ruleset, 'gen')
    const key = (seat: Echo[], share = true, id?: string) => shelf.keyOf(plan, scenarioOf(seat, id), share)
    const base = await key(echoes())
    // substats, echo main stats, a repeated echo's slot order and another ruleset's scenario id give the same program
    expect(await key(echoes((list) => { list[1].substats = { critDmg: 21 } }))).toBe(base)
    expect(await key(echoes((list) => { list[2].mainStats.primary = { key: 'atkPercent', value: 33 } }))).toBe(base)
    expect(await key(echoes((list) => { [list[3], list[4]] = [list[4], list[3]] }))).toBe(base)
    expect(await key(echoes(), true, 'ruleset-b:1506:t1:21050046')).toBe(base)
    // the key's inputs: the main echo, a set's distinct pieces, tune break boost
    expect(await key(echoes((list) => { list[0].mainEcho = false; list[1].mainEcho = true }))).not.toBe(base)
    expect(await key(echoes((list) => { list[2].id = list[1].id }))).not.toBe(base)
    expect(await key(echoes((list) => { list[4].set = 7 }))).not.toBe(base)
    expect(await key(echoes((list) => { list[3].substats = { tuneBreakBoost: 4 } }))).not.toBe(base)
    // without sharing, any echo change gives another key
    const whole = await key(echoes(), false)
    expect(whole).not.toBe(base)
    expect(await key(echoes((list) => { list[1].substats = { critDmg: 21 } }), false)).not.toBe(whole)
  })

  it('keys with reads on the scenario\'s units and the key\'s gear, excluding the rest of the catalog', async () => {
    const units = {
      'shared:a.json': 'a1', 'enemy:1': 'e1', 'resonator:1506': 'r1', 'def:1506:t1:21050046': 'd1',
      'echo:6000038': 'm1', 'echo:6000040': 'x1', 'echo:6000099': 'u1', 'set:7': 's7', 'set:9': 's9', 'set:12': 's12',
    }
    const keyWith = (patch: Record<string, string> = {}, seat = echoes()) => programShelf(memoryStore(),
      { units: async () => new Map(Object.entries({ ...units, ...patch })), generatorSha: async () => PACKAGED } as unknown as OpenedRuleset, 'gen')
      .keyOf(plan, scenarioOf(seat), true, ['def:1506:t1:21050046', 'resonator:1506', 'shared'])
    const base = await keyWith()
    // unchanged key: an echo not worn, a set not worn, and a worn echo outside the key (not the main echo)
    expect(await keyWith({ 'echo:6000099': 'u2' })).toBe(base)
    expect(await keyWith({ 'set:12': 's12b' })).toBe(base)
    expect(await keyWith({ 'echo:6000040': 'x2' })).toBe(base)
    expect(await keyWith({ 'echo:6000100': 'new' })).toBe(base)
    // changed key: the main echo, a worn set, a shared or enemy unit and the scenario's own reads
    expect(await keyWith({ 'echo:6000038': 'm2' })).not.toBe(base)
    expect(await keyWith({ 'set:9': 's9b' })).not.toBe(base)
    expect(await keyWith({ 'shared:a.json': 'a2' })).not.toBe(base)
    expect(await keyWith({ 'enemy:1': 'e2' })).not.toBe(base)
    expect(await keyWith({ 'def:1506:t1:21050046': 'd2' })).not.toBe(base)
    // keys without reads include the whole catalog, so they differ from keys with them
    const catalog = await programShelf(memoryStore(), { units: async () => new Map(Object.entries(units)), generatorSha: async () => PACKAGED } as
      unknown as OpenedRuleset, 'gen').keyOf(plan, scenarioOf(echoes()), true)
    expect(catalog).not.toBe(base)
  })

  it('stores and returns a program, and caches it in the isolate for the next instance', async () => {
    const store = memoryStore()
    const first = programShelf(store, ruleset, 'cached-gen')
    const key = (await first.keyOf(plan, scenarioOf(echoes()), true))!
    expect(await first.get(key)).toBeNull()
    expect(first.stats).toEqual({ hits: 0, misses: 1 })
    await first.put(key, program('first'))
    expect(store.keys()).toEqual([key])
    // a later message's cache reads it from the isolate and skips the store
    const reads = store.reads
    const second = programShelf(store, ruleset, 'cached-gen')
    expect(await second.get(key)).toEqual(program('first'))
    expect([second.stats, store.reads]).toEqual([{ hits: 1, misses: 0 }, reads])
  })
})
