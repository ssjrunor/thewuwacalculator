/*
  Author: Runor Ewhro
  description: checks the leaderboard's number, share, count and name formatters (core/text).
*/

import { describe, expect, it } from 'vitest'
import { compact, entries, fmtUid, grp, initialOf, pct1, playerName, plural, share, shareSpan } from '../text'

describe('numbers', () => {
  it('groups whole numbers and truncates decimals', () => {
    expect(grp(1234567)).toBe('1,234,567')
    expect(grp(999.9)).toBe('999')
  })

  it('writes compact counts', () => {
    expect(compact(940)).toBe('940')
    expect(compact(2840)).toBe('2.8k')
    expect(compact(14_200)).toBe('14k')
    expect(compact(1_400_000)).toBe('1.4m')
  })

  it('truncates a percent to one decimal', () => {
    expect(pct1(84.37)).toBe('84.3%')
    expect(pct1(100)).toBe('100.0%')
  })
})

describe('shares', () => {
  it('round a rank share up, at least 0.001%', () => {
    expect(share(25, 100)).toBe('25')
    expect(share(1, 1000)).toBe('0.1')
    expect(share(1, 1_000_000)).toBe('0.001')
    expect(share(3, 7)).toBe('43')
  })

  it('write one share or a range', () => {
    expect(shareSpan(24, 24, 100)).toBe('Top 24%')
    expect(shareSpan(24, 25, 100)).toBe('Top 24–25%')
  })
})

describe('counts and names', () => {
  it('pluralise', () => {
    expect(entries(1)).toBe('1 entry')
    expect(entries(1200)).toBe('1,200 entries')
    expect(plural(1, 'build')).toBe('1 build')
    expect(plural(2, 'build')).toBe('2 builds')
  })

  it('names a player, anonymous first', () => {
    expect(playerName({ name: 'Rover' })).toBe('Rover')
    expect(playerName({ name: 'Rover', anonymous: true })).toBe('anon')
    expect(playerName({ name: null })).toBe('Unnamed')
    expect(playerName({})).toBe('Unnamed')
  })

  it('spaces a uid in threes and returns a name initial', () => {
    expect(fmtUid('123456789')).toBe('123 456 789')
    expect(initialOf(' ágatha')).toBe('Á')
    expect(initialOf(null)).toBe('?')
  })
})
