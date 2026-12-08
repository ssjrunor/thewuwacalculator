/*
  Author: Runor Ewhro
  description: checks the letter a name shows without an avatar.
*/

import { describe, expect, it } from 'vitest'
import { initialOf } from '../format'

describe('initialOf', () => {
  it('takes the first whole character', () => {
    expect(initialOf('xuri')).toBe('X')
    expect(initialOf('𝓼𝓼𝓳𝓻𝓾𝓷𝓸𝓻')).toBe('𝓼')
    expect(initialOf('🌙 moon')).toBe('🌙')
    expect(initialOf('  漂泊者')).toBe('漂')
  })
  it('shows a question mark without a name', () => {
    for (const name of [null, undefined, '', '  ']) expect(initialOf(name)).toBe('?')
  })
})
