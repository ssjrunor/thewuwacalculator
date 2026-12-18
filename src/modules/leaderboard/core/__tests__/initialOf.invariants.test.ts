/*
  Author: Runor Ewhro
  description: checks the letter shown for a name without an avatar.
*/

import { describe, expect, it } from 'vitest'
import { initialOf } from '../text'

describe('initialOf', () => {
  it('returns the first whole character', () => {
    expect(initialOf('xuri')).toBe('X')
    expect(initialOf('𝓼𝓼𝓳𝓻𝓾𝓷𝓸𝓻')).toBe('𝓼')
    expect(initialOf('🌙 moon')).toBe('🌙')
    expect(initialOf('  漂泊者')).toBe('漂')
  })
  it('returns a question mark without a name', () => {
    for (const name of [null, undefined, '', '  ']) expect(initialOf(name)).toBe('?')
  })
})
