/*
  Author: Runor Ewhro
  description: verifies reading panel text from stored prints, and when a print
               is left to ocr.
*/

import { describe, expect, it } from 'vitest'
import stored from '@/engine/echoParser/cardText.generated.json'
import { SLOT_SPACING, SUBSTAT_ROW_CENTERS } from '@/engine/echoParser/cardRegions'
import {
  PRINT_PLACES, closestPrint, inkOf, readPanels, readPrint, type CardLang, type GrayCard, type PrintKind, type Prints,
} from '@/engine/echoParser/cardText'

const GROUND = 24
const INK = 200

// a distinct block pattern per text, as its picture
function picture(kind: PrintKind, seed: number): Uint8Array {
  const { width, height } = PRINT_PLACES[kind]
  const gray = new Uint8Array(width * height).fill(GROUND)
  let state = seed * 7919 + 13
  for (let y = 2; y + 4 <= height; y += 4) {
    for (let x = 2; x + 4 <= width; x += 4) {
      state = (state * 1103515245 + 12345) % 2147483648
      if (state % 7 > 1) continue
      for (let k = 0; k < 16; k += 1) gray[(y + (k >> 2)) * width + x + (k % 4)] = INK
    }
  }
  return gray
}

const TEXTS = {
  cost: ['1', '3', '4'], main: ['critRate', 'atk'], label: ['critRate', 'critDmg', 'atk', 'hp', 'def'],
  value: ['6.3%', '12.6%', '8.6%', '390', '50'],
}
const LANGS: CardLang[] = ['en', 'zh', 'ja']
const seedOf = (kind: keyof typeof TEXTS, text: string, lang: CardLang | null) =>
  TEXTS[kind].indexOf(text) + 1 + 10 * (lang ? LANGS.indexOf(lang) + 1 : 0) + 100 * Object.keys(TEXTS).indexOf(kind)

const prints = Object.fromEntries(Object.entries(TEXTS).map(([kind, texts]) => [kind,
  (kind === 'cost' ? [null] : LANGS).flatMap((lang) => texts.map((text) => (
    { lang, text, ink: inkOf(picture(kind as PrintKind, seedOf(kind as keyof typeof TEXTS, text, lang))) }
  )))])) as unknown as Prints

function draw(card: GrayCard, kind: keyof typeof TEXTS, text: string, lang: CardLang | null, slot: number, center = 0): void {
  const { x, width, top, height, offsets } = PRINT_PLACES[kind]
  const gray = picture(kind, seedOf(kind, text, lang))
  for (let row = 0; row < height; row += 1) {
    card.data.set(gray.subarray(row * width, (row + 1) * width),
      (center + top + row) * card.width + slot * SLOT_SPACING + x + offsets[slot])
  }
}

const places = { pitch: SLOT_SPACING, rowCenters: SUBSTAT_ROW_CENTERS }
const blankCard = (): GrayCard => ({ width: 1920, height: 1080, data: new Uint8Array(1920 * 1080).fill(GROUND) })

describe('card prints', () => {
  it('reads each panel and the language its names are printed in', () => {
    const card = blankCard()
    draw(card, 'cost', '4', null, 1)
    draw(card, 'main', 'critRate', 'ja', 1)
    TEXTS.label.forEach((label, row) => {
      // a row under a wrapped name sits lower
      draw(card, 'label', label, 'ja', 1, SUBSTAT_ROW_CENTERS[row] + (row === 2 ? 2 : 0))
      draw(card, 'value', TEXTS.value[row], 'ja', 1, SUBSTAT_ROW_CENTERS[row])
    })
    const { lang, panels } = readPanels(card, [false, true, false, false, false], prints, places)
    expect(lang).toBe('ja')
    expect(panels[1]).toEqual({ cost: '4', main: 'critRate', labels: TEXTS.label, values: TEXTS.value })
    expect(panels[0]).toEqual({ cost: null, main: null, labels: Array(5).fill(null), values: Array(5).fill(null) })
  })

  it('leaves the card to ocr when too few rows name a stat', () => {
    const card = blankCard()
    draw(card, 'cost', '4', null, 0)
    for (const row of [0, 1]) draw(card, 'label', 'atk', 'en', 0, SUBSTAT_ROW_CENTERS[row])
    const { lang, panels } = readPanels(card, [true, true, true, true, true], prints, places)
    expect(lang).toBeNull()
    expect(panels.every((panel) => panel.cost === null && panel.labels.every((label) => label === null))).toBe(true)
  })

  it('names no print that is blank, unknown, or as close to another', () => {
    const own = prints.value.filter((print) => print.lang === 'en')
    const { width, height } = PRINT_PLACES.value
    expect(readPrint(new Uint8Array(width * height).fill(GROUND), 'value', own)).toBeNull()
    expect(readPrint(picture('value', 999), 'value', own)).toBeNull()
    const known = picture('value', seedOf('value', '390', 'en'))
    expect(readPrint(known, 'value', own)).toBe('390')
    expect(readPrint(known, 'value', [...own, { lang: 'en', text: '330', ink: inkOf(known) }])).toBeNull()
  })

  it('ignores brightness and contrast, and takes a text\'s closest picture', () => {
    const gray = picture('label', 5)
    const dim = gray.map((value) => Math.round(value * 0.6 + 10))
    const match = closestPrint(inkOf(dim), [
      { lang: 'en', text: 'atk', ink: inkOf(picture('label', 6)) }, { lang: 'en', text: 'atk', ink: inkOf(gray) },
    ])
    expect(match?.text).toBe('atk')
    expect(match?.score).toBeGreaterThan(0.99)
  })
})

describe('stored prints', () => {
  it('cover every kind, and every substat in each language', () => {
    expect(Object.keys(stored.prints).sort()).toEqual(Object.keys(PRINT_PLACES).sort())
    const families = ['atk', 'hp', 'def', 'critRate', 'critDmg', 'energyRegen', 'basicAtk', 'heavyAtk', 'resonanceSkill',
      'resonanceLiberation']
    for (const lang of LANGS) {
      const own = new Set(stored.prints.label.filter(([of]) => of === lang).map(([, text]) => text))
      expect([...own].sort()).toEqual([...families].sort())
    }
  })
})
