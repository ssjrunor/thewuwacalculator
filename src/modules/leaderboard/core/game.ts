/*
  Author: Runor Ewhro
  description: game data for the leaderboard's display: resonator and weapon names, faces, pictures and colours,
               servers from a uid's first digit, sequence hues and scaling stats.
*/

import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { boardIdOf, isSharedRover, sharedResonatorId } from '@/domain/leaderboard/identity'
import { getWpnById } from '@/data/catalog/weaponCatalogService'
import { ATTR_COLORS } from '@/modules/simulation/api/appearance'
import { getBuildEvaluationTone } from '@/domain/evaluation/buildPresentation'
import { getWeightObj } from '@/data/scoring/charStatWeights'
import artScenes from '@/data/leaderboard/boardArt.generated.json'
import { resolveDisplayImage } from '@/shared/lib/displayAssets'

// the uid's first digit names the server
export const SERVERS: Record<string, { name: string; code: string }> = {
  5: { name: 'America', code: 'NA' },
  6: { name: 'Europe', code: 'EU' },
  7: { name: 'Asia', code: 'AS' },
  8: { name: 'HMT', code: 'HMT' },
  9: { name: 'SEA', code: 'SEA' },
}

// one picture of both rovers (scripts/assets/buildRoverPairArt.mjs); every element shares its gender's art
export const ROVER_PAIR_ART = { profile: '/assets/game/resonators/profiles/rover.webp', sprite: '/assets/game/resonators/sprites/rover.webp' }

// one hue per sequence, S1 to S6, with S0 in plain text colour. the css draws every hue at one lightness and chroma
// in a shuffled order, so the hues do not imply a ranking
export const SEQ_HUE: Array<number | null> = [null, 60, 310, 145, 15, 265, 100]

// text colour per server, keyed by the uid's first digit
export const SERVER_INK: Record<string, string> = { 5: '#d9822b', 6: '#5865f2', 7: '#c2457a', 8: '#2f9e8f', 9: '#8a63d2' }

// a shared rover id uses the name and element of both forms, and shows both faces
const seedOf = (id: string) => getResSeedBy(isSharedRover(id) ? boardIdOf(id) : id)
export const resName = (id: string) => seedOf(id)?.name ?? id
export const resFace = (id: string) => isSharedRover(id) ? ROVER_PAIR_ART.profile : seedOf(id)?.profile ?? '/assets/game/default.webp'
export const resAttr = (id: string) => seedOf(id)?.attribute ?? 'physical'
// a board's face, with both genders for a rover
export const boardFace = (id: string) => resFace(sharedResonatorId(id))

// the 64px display copy of a face or weapon icon, for pictures shown at 32px or less: the full picture costs rows a
// large decode each. a picture without a copy uses its own address
function thumbOf(src: string): string
function thumbOf(src: string | null | undefined): string | undefined
function thumbOf(src: string | null | undefined): string | undefined {
  return src ? resolveDisplayImage(src, 32, 2).src : undefined
}
// a resonator's or board's face, and a weapon's icon, at row size
export const resThumb = (id: string) => thumbOf(resFace(id))
export const boardThumb = (id: string) => thumbOf(boardFace(id))
export const wpnThumb = (weapon: { icon?: string | null } | null | undefined) => thumbOf(weapon?.icon)
// a board's pictures (scripts/assets/buildBoardArt.mjs), or null without any; every rover's board shares one
const ART = new Map<string, number[]>(Object.entries(artScenes))
const artKey = (id: string) => isSharedRover(sharedResonatorId(id)) ? 'rover' : id
// the preview card's backdrop
export const boardArt = (id: string): string | null => ART.has(artKey(id)) ? `/assets/game/resonators/art/${artKey(id)}.webp` : null
// the board page's picture: the dimmed scene with its size and the middle and width of the resonator's head (0 to 1),
// the lens's sharp square in the scene's pixels, and the full-size picture for opening
export interface BoardScene { src: string; w: number; h: number; x: number; y: number; head: number; lens: { src: string; x: number; y: number; side: number }; full: string }
const SCENES = new Map([...ART].map(([key, [w, h, x, y, head, left, top, side]]) => {
  const at = (cut: string) => `/assets/game/resonators/art/${key}-${cut}.webp`
  return [key, { src: at('scene'), w, h, x, y, head, lens: { src: at('lens'), x: left, y: top, side }, full: at('full') } satisfies BoardScene]
}))
export const boardScene = (id: string): BoardScene | null => SCENES.get(artKey(id)) ?? null
export const resColor = (id: string) => ATTR_COLORS[resAttr(id)] ?? ATTR_COLORS.physical ?? '#8c8c8c'
export const wpnOf = (id: string) => getWpnById(id)

// the base stat a resonator's damage scales with
export type ScaleStat = 'atk' | 'hp' | 'def'
export const SCALE_LABEL: Record<ScaleStat, string> = { atk: 'ATK', hp: 'HP', def: 'DEF' }
// the percent stat with the highest generated echo weight, which includes conversions (Jingran's HP feeds her ATK);
// ATK on a tie or without weights
export function scaleStat(id: string): ScaleStat {
  const w = getWeightObj(id)
  const atk = w.atkPercent ?? 0, hp = w.hpPercent ?? 0, def = w.defPercent ?? 0
  return atk >= hp && atk >= def ? 'atk' : hp >= def ? 'hp' : 'def'
}

// a build's CV for its colour grade: the stored critGrade, measured against the most its echo costs allow, or the CV
// less the usual two four-cost echoes for stats without one
export const cvGrade = (s: { critValue: number; critGrade?: number }) => s.critGrade ?? (s.critValue - 88) / 5

// the build score's grade colour, matching the card's score
export const scoreInk = (v: number) => ({ color: getBuildEvaluationTone(v).color })
// the grade colour of a score, or the dim ink for none
export const gradeInk = (score: number | null) => score != null ? getBuildEvaluationTone(score).color : 'var(--dim)'

export const regionCode = (region: string | null) => region && SERVERS[region] ? SERVERS[region].code : null
