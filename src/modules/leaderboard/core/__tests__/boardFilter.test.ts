/*
  Author: Runor Ewhro
  description: checks the board requests built from a board's filters (core/boardFilter).
*/

import { describe, expect, it } from 'vitest'
import { boardQuery, erQuery, erSet, erText, NONE, PAGE, serverFiltered, type Filter } from '../boardFilter'

const filter = (over: Partial<Filter>): Filter => ({ ...NONE, ...over })

describe('board requests', () => {
  it('omit unset filters and the first offset', () => {
    expect(boardQuery('1205', NONE)).toEqual({ resonatorId: '1205', team: undefined, weapon: undefined, region: undefined,
      sequence: undefined, offset: undefined, limit: PAGE })
    expect(boardQuery('1205', NONE, 0).offset).toBeUndefined()
    expect(boardQuery('1205', NONE, 200).offset).toBe(200)
  })

  it('include team, weapon, server and sequence, and sequence 0', () => {
    expect(boardQuery('1205', filter({ team: 't1', weapon: '21010016', region: '6', sequence: 0 }))).toMatchObject({
      team: 't1', weapon: '21010016', region: '6', sequence: 0 })
  })

  it('add the Energy Regen range and the cursor for a range page', () => {
    const f = filter({ team: 't1', erMin: 120, erMax: null })
    expect(erQuery('1205', f)).toMatchObject({ team: 't1', erMin: 120, erMax: undefined, after: undefined, limit: PAGE })
    expect(erQuery('1205', f, 'c2').after).toBe('c2')
    expect(erQuery('1205', f, null).after).toBeUndefined()
  })
})

describe('filter state', () => {
  it('distinguishes a range from server filters', () => {
    expect(erSet(NONE)).toBe(false)
    expect(erSet(filter({ erMax: 140 }))).toBe(true)
    expect(serverFiltered(filter({ erMin: 120 }))).toBe(false)
    expect(serverFiltered(filter({ sequence: 0 }))).toBe(true)
  })

  it('writes a range', () => {
    expect(erText(120, 140)).toBe('120–140%')
    expect(erText(120, null)).toBe('120%+')
    expect(erText(null, 140)).toBe('under 140%')
    expect(erText(null, null)).toBe('any')
  })
})
