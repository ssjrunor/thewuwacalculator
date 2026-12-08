/*
  Author: Runor Ewhro
  description: checks that paging the leaderboard answers into lines changes only line breaks.
*/

import { describe, expect, it } from 'vitest'
import { FAQ, faqLines, faqOrder } from '../faq'

// the answers are the dev's own words: paging them into lines may only move line breaks
describe('faqLines', () => {
  it('preserves every word of every answer, in order', () => {
    for (const { a } of FAQ) expect(faqLines(a).join(' ')).toBe(a.trim().replace(/\s+/g, ' '))
  })
  it('does not break at an ellipsis', () => {
    for (const { a } of FAQ) for (const line of faqLines(a)) expect(line.startsWith('.')).toBe(false)
  })
})

describe('faqOrder', () => {
  it('lists every question once, the page\'s own first', () => {
    for (const page of ['board', 'boards', 'activity', 'profiles', 'player', 'me', 'staff'] as const) {
      const seq = faqOrder(page)
      expect([...seq].sort()).toEqual(FAQ.map((_, i) => i))
    }
    expect(faqOrder('board').slice(0, 3)).toEqual([0, 3, 2])
  })
})
