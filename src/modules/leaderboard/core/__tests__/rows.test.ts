/*
  Author: Runor Ewhro
  description: checks how a board row becomes a listed row (core/rows fromBoard).
*/

import { describe, expect, it } from 'vitest'
import type { BoardRow } from '@/domain/leaderboard/api'
import { fromBoard } from '../rows'

const row = {
  rank: 3, buildId: '1205-41', formId: '1205', uid: '600000001', name: 'Rover', region: '6', sequence: 2, score: 151.2,
  damage: 812_345, drawnAt: 1_766_000_000_000, scenario: { id: 'r1:t1:w1' }, slug: 'rover',
} as unknown as BoardRow

describe('fromBoard', () => {
  it('copies the row with the board and its size', () => {
    expect(fromBoard('1205', 900, row)).toMatchObject({
      buildId: '1205-41', resonatorId: '1205', formId: '1205', rank: 3, total: 900, uid: '600000001', name: 'Rover',
      region: '6', sequence: 2, score: 151.2, damage: 812_345, at: 1_766_000_000_000, slug: 'rover',
    })
  })

  it('fills missing stats, sets, dpr and look', () => {
    expect(fromBoard('1205', 900, row)).toMatchObject({ stats: null, sets: [], dpr: null, look: null })
  })

  it('preserves the form a row was read as', () => {
    expect(fromBoard('1501', 10, { ...row, formId: '1502' }).formId).toBe('1502')
  })
})
