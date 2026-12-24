/*
  Author: Runor Ewhro
  description: checks a scorer check's parts: gear tokens, the smallest draw covering a board's gear, and a scenario's
               verdict from its samples, comparing a program only when both hashes have the same version.
*/

import { describe, expect, it } from 'vitest'
import { checkVerdict, compareScores, type StoredScore } from '../src/leaderboard/features/rulesets/checks.ts'
import { sampleTokens, coverPick, spreadPick } from '../src/leaderboard/board/sample.ts'

const echo = (id: string, set: number, mainEcho = false) => ({ slot: 0, id, set, mainEcho, main: null, substats: {} })

describe('checks', () => {
  it('distinguishes builds by sequence, main echo and each set\'s piece count', () => {
    expect(sampleTokens({ resonator: { id: '1108', level: 90, sequence: 2, skillLevels: {} },
      echoes: [echo('6000052', 8, true), echo('a', 8), echo('b', 8), echo('c', 5), echo('d', 5)] } as never))
      .toEqual(['seq:2', 'main:6000052', 'set:8:3', 'set:5:2'])
    expect(sampleTokens({ resonator: { id: '1108', level: 90, sequence: 0, skillLevels: {} }, echoes: [] } as never)).toEqual(['seq:0', 'main:none'])
  })

  it('draws the fewest builds that cover all gear, then fills to the minimum, up to the cap', () => {
    const builds = [
      { id: 1, tokens: ['seq:0', 'main:a', 'set:8:5'] },
      { id: 2, tokens: ['seq:0', 'main:a', 'set:8:5'] },
      { id: 3, tokens: ['seq:2', 'main:b', 'set:8:5'] },
      { id: 4, tokens: ['seq:0', 'main:a', 'set:5:2', 'set:8:3'] },
    ]
    expect(coverPick(builds, 1, 10).map((build) => build.id)).toEqual([3, 4])
    // the earliest undrawn builds fill the minimum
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

    it('draws each scenario\'s minimum, and covers all gear across them', () => {
      const picks = spreadPick([builds, builds, builds, builds], 2, 12)
      expect(picks.map((picked) => picked.length)).toEqual([2, 2, 2, 2])
      for (const picked of picks) expect(new Set(picked.map((build) => build.local)).size).toBe(2)
      expect(worn(picks)).toEqual(new Set(builds.flatMap((build) => build.tokens)))
    })

    it('draws more when the minimum misses gear, up to the cap', () => {
      const picks = spreadPick([builds, builds], 1, 12)
      expect(worn(picks)).toEqual(new Set(builds.flatMap((build) => build.tokens)))
      expect(picks.flat()).toHaveLength(5)
      expect(spreadPick([builds, builds], 1, 2).map((picked) => picked.length)).toEqual([2, 2])
    })

    it('draws gear from the only scenario with it, and every build of a smaller scenario', () => {
      const picks = spreadPick([[builds[0]!], [builds[0]!, builds[2]!, builds[4]!], []], 1, 12)
      expect(picks[0]).toEqual([builds[0]])
      expect(new Set(picks[1])).toEqual(new Set([builds[2], builds[4]]))
      expect(picks[2]).toEqual([])
    })
  })

  it('returns a scenario\'s verdict from its samples: all alike, alike for unchanged programs, or different', () => {
    expect(checkVerdict({ samples: 4, differing: 0, same_program: 4, program_differing: 0 })).toBe('same')
    expect(checkVerdict({ samples: 4, differing: 3, same_program: 1, program_differing: 0 })).toBe('program')
    expect(checkVerdict({ samples: 4, differing: 1, same_program: 4, program_differing: 1 })).toBe('differs')
    // every program changed, so no sample shows an unchanged evaluation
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

    it('matches on another ruleset, and through earlier rollouts that reused the score', () => {
      expect(compare(stored())).toEqual({ fields: [], sameProgram: true })
      expect(compare(stored({ input: input('older') }))).toEqual({ fields: [], sameProgram: true })
    })

    it('differs where the program does', () => {
      expect(compare(stored({ program: hash('b') }))).toEqual({ fields: ['program'], sameProgram: false })
      expect(compare(stored({ program: null }))).toEqual({ fields: ['program'], sameProgram: false })
    })

    it('compares a hash containing its ruleset by the rest of the score, not as an unchanged program', () => {
      const old = { program: hash('b'), programV: undefined }
      expect(compare(stored(old))).toEqual({ fields: [], sameProgram: false })
      expect(compare(stored(old, { damage: 11_999 }))).toEqual({ fields: ['damage'], sameProgram: false })
      expect(compare(stored({ ...old, input: { ...input('live'), teamId: 't2' } }))).toEqual({ fields: ['input'], sameProgram: false })
    })
  })
})
