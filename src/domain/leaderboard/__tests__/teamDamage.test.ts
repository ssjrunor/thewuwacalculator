/*
  Author: Runor Ewhro
  description: checks a cell's displayed team damage per rotation (scoredTeamDamage): from the scored damage on an
               energy regen repair, from the stored breakdown otherwise, and the pass count against the scoring
               program's loop.
*/

import { describe, expect, it } from 'vitest'
import { packSections } from '@/engine/rotationGen/editorProgram'
import { ROTATION_PASSES, scoredTeamDamage, type TeamLedger } from '../api'

const team: TeamLedger = { total: 2_263_310.7, members: [{ resonatorId: '1505', damage: 53_063.5 }], buffs: [] }

describe('scored team damage', () => {
  it('matches the run count of the scoring programs\' loop', () => {
    const loop = packSections([]).find((node: { type: string; kind?: string }) => node.type === 'loop' && node.kind === 'start')
    expect(loop.runs).toBe(ROTATION_PASSES)
  })

  it('returns the scored damage per pass for a repaired cell', () => {
    expect(scoredTeamDamage({ damage: 9_184_617, dpr: 53_063.5 }, '1505', team, true)).toBe(9_184_617 / ROTATION_PASSES)
  })

  it('returns the stored breakdown total for any other cell', () => {
    expect(scoredTeamDamage({ damage: 9_184_617, dpr: 53_063.5 }, '1505', team, false)).toBe(2_263_310.7)
  })

  it('returns the stored breakdown total for a repaired cell without a damage', () => {
    expect(scoredTeamDamage({ damage: null, dpr: 53_063.5 }, '1505', team, true)).toBe(2_263_310.7)
  })
})
