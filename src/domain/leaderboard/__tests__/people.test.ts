/*
  Author: Runor Ewhro
  description: checks profile slug generation and URL matching.
*/

import { describe, expect, it } from 'vitest'
import { slugOf, slugOfSegment } from '../../app/people'

describe('account address slugs', () => {
  it('normalizes Latin letters to lowercase without accents and joins alphanumeric groups with a dash', () => {
    expect(slugOf('Ana Plays!')).toBe('ana-plays')
    expect(slugOf('  Café  ')).toBe('cafe')
    expect(slugOf('ＡＢＣ')).toBe('abc')
    // a latin name is extracted without surrounding symbols and letters of other scripts
    expect(slugOf('˚.⋆꒰১ 𝓼𝓼𝓳𝓻𝓾𝓷𝓸𝓻  ໒꒱⋆.˚')).toBe('ssjrunor')
    expect(slugOf('x'.repeat(40))).toHaveLength(32)
  })

  it('preserves non-Latin letters and digits in names without Latin letters', () => {
    expect(slugOf('鳴潮 2')).toBe('鳴潮-2')
    expect(slugOf('ちゃん')).toBe('ちゃん')
  })

  it('returns the fallback word for a name without usable characters', () => {
    expect(slugOf('!!!')).toBe('player')
    expect(slugOf(null)).toBe('player')
  })

  it('reads a slug as itself', () => {
    for (const slug of ['ana-plays', 'cafe', '鳴潮-2', 'player-3']) expect(slugOf(slug)).toBe(slug)
  })

  it('reads an address segment by folding its case alone', () => {
    expect(slugOfSegment('Ana-Plays')).toBe('ana-plays')
    expect(slugOfSegment('১-ssjrunor-໒')).toBe('১-ssjrunor-໒')
  })
})
