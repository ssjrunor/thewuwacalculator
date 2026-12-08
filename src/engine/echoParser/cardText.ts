/*
  Author: Runor Ewhro
  description: reads the card's fixed text by comparing it with stored prints. the bot prints costs, stat names, rolls
               and skill levels from a short list, in one font at fixed whole-pixel places, so each is one of a few
               pictures (cardText.generated.json, built by scripts/analysis/cardText.mjs). a print is named only when
               it matches one picture closely and no other nearly as well; anything else (a resized card, a stat the
               pictures lack) is left to ocr.
*/

export type CardLang = 'en' | 'zh' | 'ja'
export type SkillKind = 'normalAttack' | 'resonanceLiberation' | 'forteCircuit' | 'introSkill' | 'resonanceSkill'
export type PanelKind = 'cost' | 'main' | 'label' | 'value'
export type PrintKind = PanelKind | SkillKind

interface PrintPlace {
  x: number
  width: number
  // from the card's top, or for a substat row from its center
  top: number
  height: number
  // each panel's whole-pixel offset from the panel pitch
  offsets: readonly number[]
  // the correlation a match needs, and its lead over the next text
  minScore: number
  minLead: number
}

const skillPlace = (x: number, top: number): PrintPlace => ({
  x, width: 94, top, height: 28, offsets: [0], minScore: 0.985, minLead: 0.015,
})

// measured over 400 local cards at 1920x1080 in the three languages (the build script prints the same figures): true
// matches score 0.987 and up, and the closest wrong text 0.97 for skill levels, 0.959 for rolls, 0.904 for names
export const PRINT_PLACES: Record<PrintKind, PrintPlace> = {
  cost: { x: 336, width: 20, top: 675, height: 24, offsets: [0, -2, -2, 0, 0], minScore: 0.97, minLead: 0.03 },
  main: { x: 215, width: 173, top: 724, height: 24, offsets: [0, 1, 1, 1, 0], minScore: 0.96, minLead: 0.03 },
  label: { x: 64, width: 230, top: -8, height: 17, offsets: [0, 4, 4, 4, 4], minScore: 0.96, minLead: 0.03 },
  value: { x: 302, width: 73, top: -11, height: 22, offsets: [0, 4, 4, 4, 4], minScore: 0.98, minLead: 0.02 },
  // each skill's level lies over its own part of the card's background, so each has its own pictures
  normalAttack: skillPlace(1060, 186),
  resonanceLiberation: skillPlace(1260, 340),
  forteCircuit: skillPlace(1180, 585),
  introSkill: skillPlace(920, 585),
  resonanceSkill: skillPlace(834, 340),
}

// a row under a wrapped english name sits up to three pixels lower
const LABEL_DROPS = [0, 1, 2, 3] as const

// grey brightness of the whole card, one byte a pixel
export interface GrayCard { width: number; height: number; data: Uint8Array }

// a print's brightness above its ground, scaled to unit length, so a dot product is a correlation
export function inkOf(gray: ArrayLike<number>): Float32Array {
  const histogram = new Uint32Array(256)
  for (let i = 0; i < gray.length; i += 1) histogram[gray[i]] += 1
  let ground = 0
  for (let seen = histogram[0]; seen < gray.length * 0.3; seen += histogram[ground]) ground += 1
  const ink = new Float32Array(gray.length)
  let energy = 0
  for (let i = 0; i < gray.length; i += 1) {
    const value = gray[i] - ground - 8
    if (value <= 0) continue
    ink[i] = value
    energy += value * value
  }
  if (energy > 0) {
    const scale = 1 / Math.sqrt(energy)
    for (let i = 0; i < ink.length; i += 1) ink[i] *= scale
  }
  return ink
}

export function cropGray(card: GrayCard, x: number, y: number, width: number, height: number): Uint8Array {
  const crop = new Uint8Array(width * height)
  for (let row = 0; row < height; row += 1) {
    const from = (y + row) * card.width + x
    crop.set(card.data.subarray(from, from + width), row * width)
  }
  return crop
}

export function cropPrint(card: GrayCard, kind: PrintKind, panelX = 0, slot = 0, rowCenter = 0): Uint8Array {
  const { x, width, top, height, offsets } = PRINT_PLACES[kind]
  return cropGray(card, panelX + x + offsets[slot], rowCenter + top, width, height)
}

// one stored picture of a printed text
export interface Print { lang: CardLang | null; text: string; ink: Float32Array }
export type Prints = Record<PrintKind, Print[]>

export interface PrintMatch { text: string; score: number; lead: number }

export function closestPrint(ink: Float32Array, prints: readonly Print[]): PrintMatch | null {
  const scores = new Map<string, number>()
  for (const print of prints) {
    let score = 0
    for (let i = 0; i < ink.length; i += 1) score += ink[i] * print.ink[i]
    if (score > (scores.get(print.text) ?? -1)) scores.set(print.text, score)
  }
  let best: PrintMatch | null = null
  let next = 0
  for (const [text, score] of scores) {
    if (!best || score > best.score) {
      next = best?.score ?? 0
      best = { text, score, lead: 0 }
    } else if (score > next) next = score
  }
  return best && { ...best, lead: best.score - next }
}

export function readPrint(gray: Uint8Array, kind: PrintKind, prints: readonly Print[]): string | null {
  const match = closestPrint(inkOf(gray), prints)
  const { minScore, minLead } = PRINT_PLACES[kind]
  return match && match.score >= minScore && match.lead >= minLead ? match.text : null
}

// what one panel prints, null where no picture matched. names are stat families ("critRate", "atk")
export interface PanelText {
  cost: string | null
  main: string | null
  labels: Array<string | null>
  values: Array<string | null>
}

export interface PanelPlaces { pitch: number; rowCenters: readonly number[] }

const LANGS: readonly CardLang[] = ['en', 'zh', 'ja']
// rows that have to name a stat in one language before the card counts as printed in it
const MIN_LANG_ROWS = 3

// the language the substat names are printed in, and every filled panel's text; lang is null (and every panel is left
// to ocr) when too few rows match any language or two match about as often
export function readPanels(card: GrayCard, filled: readonly boolean[], prints: Prints,
  { pitch, rowCenters }: PanelPlaces): { lang: CardLang | null; panels: PanelText[] } {
  const unread = (): PanelText => ({
    cost: null, main: null, labels: rowCenters.map(() => null), values: rowCenters.map(() => null),
  })
  const labelsIn = (lang: CardLang) => {
    const own = prints.label.filter((print) => print.lang === lang)
    return filled.map((on, slot) => rowCenters.map((center) => {
      if (!on) return null
      for (const drop of LABEL_DROPS) {
        const text = readPrint(cropPrint(card, 'label', slot * pitch, slot, center + drop), 'label', own)
        if (text) return text
      }
      return null
    }))
  }
  const ranked = LANGS.map((lang) => {
    const labels = labelsIn(lang)
    return { lang, labels, rows: labels.flat().filter(Boolean).length }
  }).sort((left, right) => right.rows - left.rows)
  const [lead, rival] = ranked
  if (lead.rows < MIN_LANG_ROWS || rival.rows * 2 > lead.rows) return { lang: null, panels: filled.map(unread) }

  const own = (kind: PanelKind) => prints[kind].filter((print) => print.lang === null || print.lang === lead.lang)
  const [costs, mains, values] = [own('cost'), own('main'), own('value')]
  return {
    lang: lead.lang,
    panels: filled.map((on, slot) => (on ? {
      cost: readPrint(cropPrint(card, 'cost', slot * pitch, slot), 'cost', costs),
      main: readPrint(cropPrint(card, 'main', slot * pitch, slot), 'main', mains),
      labels: lead.labels[slot],
      values: rowCenters.map((center) => readPrint(cropPrint(card, 'value', slot * pitch, slot, center), 'value', values)),
    } : unread())),
  }
}

const SKILLS: readonly SkillKind[] = ['normalAttack', 'resonanceLiberation', 'forteCircuit', 'introSkill', 'resonanceSkill']

// each skill's printed level, null where no picture matched
export function readSkillLevels(card: GrayCard, prints: Prints): Record<SkillKind, string | null> {
  return Object.fromEntries(SKILLS.map((skill) => (
    [skill, readPrint(cropPrint(card, skill), skill, prints[skill])]
  ))) as Record<SkillKind, string | null>
}
