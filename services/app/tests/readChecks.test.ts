/*
  Author: Runor Ewhro
  description: checks the automatic staff report of a card read: a name that would change the boards, a new build's
               doubts, and no report for a clean read.
*/

import { describe, expect, it } from 'vitest'
import type { ReadFlag, BuildReadResult } from '@lb/contract/read'
import { readCheckDetails } from '../src/leaderboard/features/read/ingest.ts'

function readWith(name: string | null, flags: ReadFlag[] = [], review: BuildReadResult['confidence']['review'] = undefined): BuildReadResult {
  return {
    parserVer: 'test',
    outcome: 'ok',
    uid: '500144374',
    resonatorId: '1509',
    snapshot: {
      v: 1, gameVer: 'v', uid: '500144374', name,
      resonator: { id: '1509', level: 90, sequence: 0,
        skillLevels: { normalAttack: 10, resonanceSkill: 10, forteCircuit: 10, resonanceLiberation: 10, introSkill: 10 } },
      weapon: { id: '21010016', level: 90 },
      echoes: [],
    },
    confidence: { frameScore: 1, botFrame: true, uidAgreed: true, resonatorCandidates: [], echoes: [], issues: [],
      ...(review ? { review } : {}), ...(flags.length ? { flags } : {}) },
    ms: 0,
  } as BuildReadResult
}

describe('read check reports', () => {
  it('reports nothing for a clean read', () => {
    expect(readCheckDetails(readWith('xuri'), { name: null, nameAt: null }, 0, true)).toBeNull()
    expect(readCheckDetails(readWith('xuri'), { name: 'xuri', nameAt: null }, 0, true)).toBeNull()
  })

  it('reports a missing name only for a player without a stored one', () => {
    expect(readCheckDetails(readWith(null, ['name_obscured']), { name: null, nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(readWith(null, ['name_unread']), { name: null, nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(readWith(null, ['name_obscured']), { name: 'xuri', nameAt: null }, 0, true)).toBeNull()
    // a repeat of a stored build reports no doubts
    expect(readCheckDetails(readWith(null, ['name_obscured']), { name: null, nameAt: null }, 0, false)).toBeNull()
  })

  it('opens no report for a card that prints no name, and names it in a report filed for another doubt', () => {
    expect(readCheckDetails(readWith(null, ['name_blank']), { name: null, nameAt: null }, 0, true)).toBeNull()
    const other = readCheckDetails(readWith(null, ['name_blank', 'level_unread']), { name: null, nameAt: null }, 0, true)
    expect(other?.checks).toEqual(['level'])
  })

  it('reports a doubtful name change, with or without a repeat, and no plain one', () => {
    const edge = readWith('Marmalade-', ['name_edge'])
    expect(readCheckDetails(edge, { name: '~Marmalade~', nameAt: null }, 0, false)).not.toBeNull()
    expect(readCheckDetails(edge, { name: '~Marmalade~', nameAt: 100 }, 100, false)).not.toBeNull()
    expect(readCheckDetails(readWith('Marmalade'), { name: '~Marmalade~', nameAt: null }, 0, true)).toBeNull()
  })

  it('ignores the name on a card older than the stored name\'s card', () => {
    expect(readCheckDetails(readWith('Marmalade-', ['name_edge']), { name: '~Marmalade~', nameAt: 100 }, 50, false)).toBeNull()
  })

  it('reports edge punctuation only on a new name', () => {
    const edge = readWith('Marmalade-', ['name_edge'])
    expect(readCheckDetails(edge, { name: null, nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(edge, { name: 'Marmalade', nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(edge, { name: 'Marmalade-', nameAt: null }, 0, true)).toBeNull()
  })

  it('reports an unconfirmed name whenever it would be shown', () => {
    const unsure = readWith('Λξεα', ['name_unconfirmed'])
    expect(readCheckDetails(unsure, { name: null, nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(unsure, { name: 'Λæα', nameAt: null }, 0, false)).not.toBeNull()
    expect(readCheckDetails(unsure, { name: 'Λξεα', nameAt: null }, 0, true)).toBeNull()
  })

  it('reports corrections and build doubts once, for a new build only', () => {
    const read = readWith('xuri', ['level_unread', 'weapon_disagrees'], [{ slot: 2, key: 'critDmg' }])
    expect(readCheckDetails(read, { name: 'xuri', nameAt: null }, 0, true)).not.toBeNull()
    expect(readCheckDetails(read, { name: 'xuri', nameAt: null }, 0, false)).toBeNull()
  })

  it('opens no report for value corrections or a missing weapon alone', () => {
    expect(readCheckDetails(readWith('xuri', [], [{ slot: 2, key: 'critDmg' }]), { name: 'xuri', nameAt: null }, 0, true)).toBeNull()
    expect(readCheckDetails(readWith('xuri', ['weapon_unread']), { name: 'xuri', nameAt: null }, 0, true)).toBeNull()
    expect(readCheckDetails(readWith('xuri', ['weapon_unread', 'level_unread']), { name: 'xuri', nameAt: null }, 0, true)?.checks).toEqual(['level'])
  })

  it('reports nothing for doubts the reader resolved', () => {
    expect(readCheckDetails(readWith('xuri', ['resonator_by_art', 'weapon_disagrees']), { name: 'xuri', nameAt: null }, 0, true)).toBeNull()
  })
})
