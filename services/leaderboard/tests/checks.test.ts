/*
  Author: Runor Ewhro
  description: a check's parts that decide nothing by hash: the gear a build is told apart by, the draw that covers
               every kind of gear a board has with the fewest builds, and a scenario's verdict from what its samples
               scored. a stored score is compared across rulesets: by its program where the hashes compare, else by
               the rest.
*/

import { describe, expect, it } from 'vitest'
import { coverPick, sampleTokens, spreadPick } from '../src/board/store.ts'
import { checkVerdict, compareScores, type StoredScore } from '../src/api/moderation/checks.ts'

const echo = (id: string, set: number, mainEcho = false) => ({ slot: 0, id, set, mainEcho, main: null, substats: {} })

describe('checks', () => {
  it('distinguishes builds by sequence, main echo and each set\'s piece count', () => {
    expect(sampleTokens({ resonator: { id: '1108', level: 90, sequence: 2, skillLevels: {} },
      echoes: [echo('6000052', 8, true), echo('a', 8), echo('b', 8), echo('c', 5), echo('d', 5)] } as never))
      .toEqual(['seq:2', 'main:6000052', 'set:8:3', 'set:5:2'])
    expect(sampleTokens({ resonator: { id: '1108', level: 90, sequence: 0, skillLevels: {} }, echoes: [] } as never)).toEqual(['seq:0', 'main:none'])
  })

  it('draws the fewest builds that wear everything, then fills to the minimum, up to the cap', () => {
    const builds = [
      { id: 1, tokens: ['seq:0', 'main:a', 'set:8:5'] },
      { id: 2, tokens: ['seq:0', 'main:a', 'set:8:5'] },
      { id: 3, tokens: ['seq:2', 'main:b', 'set:8:5'] },
      { id: 4, tokens: ['seq:0', 'main:a', 'set:5:2', 'set:8:3'] },
    ]
    expect(coverPick(builds, 1, 10).map((build) => build.id)).toEqual([3, 4])
    // the minimum is met from the earliest builds not already drawn
    expect(coverPick(builds, 4, 10).map((build) => build.id)).toEqual([1, 2, 3, 4])
    expect(coverPick(builds, 1, 2)).toHaveLength(2)
    expect(coverPick([], 2, 10)).toEqual([])
  })

  describe('spreads a board\'s gear over its scenarios', () => {
    const builds = [
      { local: 1, tokens: ['seq:0', 'main:a'] }, { local: 2, tokens: ['seq:0', 'main:a'] },
      { local: 3, tokens: ['seq:2', 'main:b'] }, { local: 4, tokens: ['seq:0', 'main:c'] },
      { local: 5, tokens: ['seq:1', 'main:d'] }, { local: 6, tokens: ['seq:0', 'main:e'] },
    ]
    const worn = (picks: Array<Array<{ tokens: string[] }>>) => new Set(picks.flat().flatMap((build) => build.tokens))

    it('gives each scenario its minimum, and everything is worn somewhere', () => {
      const picks = spreadPick([builds, builds, builds, builds], 2, 12)
      expect(picks.map((picked) => picked.length)).toEqual([2, 2, 2, 2])
      for (const picked of picks) expect(new Set(picked.map((build) => build.local)).size).toBe(2)
      expect(worn(picks)).toEqual(new Set(builds.flatMap((build) => build.tokens)))
    })

    it('draws more where the minimum leaves gear out, up to the cap', () => {
      const picks = spreadPick([builds, builds], 1, 12)
      expect(worn(picks)).toEqual(new Set(builds.flatMap((build) => build.tokens)))
      expect(picks.flat()).toHaveLength(5)
      expect(spreadPick([builds, builds], 1, 2).map((picked) => picked.length)).toEqual([2, 2])
    })

    it('takes gear from the one scenario that has it, and all a scenario has when that is less', () => {
      const picks = spreadPick([[builds[0]!], [builds[0]!, builds[2]!, builds[4]!], []], 1, 12)
      expect(picks[0]).toEqual([builds[0]])
      expect(new Set(picks[1])).toEqual(new Set([builds[2], builds[4]]))
      expect(picks[2]).toEqual([])
    })
  })

  it('judges a scenario by its samples: all alike, alike wherever the program held, or differs', () => {
    expect(checkVerdict({ samples: 4, differing: 0, same_program: 4, program_differing: 0 })).toBe('same')
    expect(checkVerdict({ samples: 4, differing: 3, same_program: 1, program_differing: 0 })).toBe('program')
    expect(checkVerdict({ samples: 4, differing: 1, same_program: 4, program_differing: 1 })).toBe('differs')
    // every program changed: nothing shows the evaluation unchanged
    expect(checkVerdict({ samples: 2, differing: 2, same_program: 0, program_differing: 0 })).toBe('differs')
    expect(checkVerdict({ samples: 0, differing: 0, same_program: 0, program_differing: 0 })).toBe('differs')
  })

  describe('compares a stored score with a fresh one', () => {
    const KEY = '1108:t1:21020086'
    const hash = (digit: string) => digit.repeat(64)
    const input = (ruleset: string) => ({ v: 1, scenarioId: `${ruleset}:${KEY}`, teamId: 't1', scoredSlot: 0, members: [], enemy: {} })
    const fresh = (extra = {}) => ({ scenarioId: `new:${KEY}`, status: 'ok', score: 120, damage: 12_000, reason: null, contribution: null,
      input: input('new'), anchors: null, programSha256: hash('a'), programV: 2, stats: null, ...extra }) as never
    const stored = (detail = {}, extra = {}) => ({ status: 'ok', score: 120, damage: 12_000, flags: 0, reason: null, stats: null,
      detail: { contribution: null, input: input('live'), anchors: null, program: hash('a'), programV: 2, ...detail }, ...extra }) as unknown as StoredScore
    const compare = (old: StoredScore, score = fresh()) => compareScores(old, score, KEY, 'new', 'live')

    it('alike on another ruleset, and through earlier rollouts that kept it', () => {
      expect(compare(stored())).toEqual({ fields: [], sameProgram: true })
      expect(compare(stored({ input: input('older') }))).toEqual({ fields: [], sameProgram: true })
    })

    it('differs where the program does', () => {
      expect(compare(stored({ program: hash('b') }))).toEqual({ fields: ['program'], sameProgram: false })
      expect(compare(stored({ program: null }))).toEqual({ fields: ['program'], sameProgram: false })
    })

    it('judges a hash that named its ruleset by the rest of the score and never counts it as an unchanged program', () => {
      const old = { program: hash('b'), programV: undefined }
      expect(compare(stored(old))).toEqual({ fields: [], sameProgram: false })
      expect(compare(stored(old, { damage: 11_999 }))).toEqual({ fields: ['damage'], sameProgram: false })
      expect(compare(stored({ ...old, input: { ...input('live'), teamId: 't2' } }))).toEqual({ fields: ['input'], sameProgram: false })
    })
  })
})
