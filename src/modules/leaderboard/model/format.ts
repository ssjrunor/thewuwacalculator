/*
  Author: Runor Ewhro
  description: the leaderboard's names, faces and number formats: resonators
               come from the seed catalog, regions from the uid's first digit.
*/

import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { boardIdOf, isSharedRover, sharedResonatorId } from '@/domain/leaderboard/identity'
import { getWpnById } from '@/data/catalog/weaponCatalogService'
import { ATTR_COLORS } from '@/modules/simulation/model/display'
import { getBuildEvaluationTone } from '@/modules/simulation/model/buildEvaluationDisplay'
import { getWeightObj } from '@/data/scoring/charStatWeights'
import { formatTrunc, formatTruncCompact } from '@/shared/lib/number'
import artScenes from './boardArt.generated.json'

// the uid's first digit names the server
export const SERVERS: Record<string, { name: string; code: string }> = {
  5: { name: 'America', code: 'NA' },
  6: { name: 'Europe', code: 'EU' },
  7: { name: 'Asia', code: 'AS' },
  8: { name: 'HMT', code: 'HMT' },
  9: { name: 'SEA', code: 'SEA' },
}

// the letter a name shows without an avatar: its first whole character, since a styled letter or an emoji takes two
// places in a string
export const initialOf = (name: string | null | undefined): string => [...(name ?? '').trim()][0]?.toUpperCase() ?? '?'

// both rovers in one picture (scripts/assets/buildRoverPairArt.mjs): every element shares its gender's art
export const ROVER_PAIR_ART = { profile: '/assets/game/resonators/profiles/rover.webp', sprite: '/assets/game/resonators/sprites/rover.webp' }

// a shared rover id reads the name and element both forms have, and shows both faces
const seedOf = (id: string) => getResSeedBy(isSharedRover(id) ? boardIdOf(id) : id)
export const resName = (id: string) => seedOf(id)?.name ?? id
export const resFace = (id: string) => isSharedRover(id) ? ROVER_PAIR_ART.profile : seedOf(id)?.profile ?? '/assets/game/default.webp'
export const resAttr = (id: string) => seedOf(id)?.attribute ?? 'physical'
// a board's face: never one gender of a rover
export const boardFace = (id: string) => resFace(sharedResonatorId(id))
// a board's pictures (scripts/assets/buildBoardArt.mjs), or null without any; every rover's board shares one
const ART = new Map<string, number[]>(Object.entries(artScenes))
const artKey = (id: string) => isSharedRover(sharedResonatorId(id)) ? 'rover' : id
// the preview card's backdrop
export const boardArt = (id: string): string | null => ART.has(artKey(id)) ? `/assets/game/resonators/art/${artKey(id)}.webp` : null
// the board page's picture. the dimmed scene, its size, and the middle and width of the resonator's head in it, 0 to
// 1; the sharp square the lens shows, placed in the scene's pixels; and the whole picture at full size, for when it
// opens
export interface BoardScene { src: string; w: number; h: number; x: number; y: number; head: number; lens: { src: string; x: number; y: number; side: number }; full: string }
const SCENES = new Map([...ART].map(([key, [w, h, x, y, head, left, top, side]]) => {
  const at = (cut: string) => `/assets/game/resonators/art/${key}-${cut}.webp`
  return [key, { src: at('scene'), w, h, x, y, head, lens: { src: at('lens'), x: left, y: top, side }, full: at('full') } satisfies BoardScene]
}))
export const boardScene = (id: string): BoardScene | null => SCENES.get(artKey(id)) ?? null
export const resColor = (id: string) => ATTR_COLORS[resAttr(id)] ?? ATTR_COLORS.physical ?? '#8c8c8c'
export const wpnOf = (id: string) => getWpnById(id)

// the base stat a resonator's damage grows with
export type ScaleStat = 'atk' | 'hp' | 'def'
export const SCALE_LABEL: Record<ScaleStat, string> = { atk: 'ATK', hp: 'HP', def: 'DEF' }
// read from the resonator's generated echo weights, so conversions count (Jingran's HP feeds her ATK): the percent
// stat weighted highest, ATK on a tie or with no weights
export function scaleStat(id: string): ScaleStat {
  const w = getWeightObj(id)
  const atk = w.atkPercent ?? 0, hp = w.hpPercent ?? 0, def = w.defPercent ?? 0
  return atk >= hp && atk >= def ? 'atk' : hp >= def ? 'hp' : 'def'
}

// simulation values (damage, stats, scores, shares) are truncated, never rounded up
export const grp = (n: number) => formatTrunc(n)
// a count in a few characters: 940, 2.8k, 14k, 1.4m
export const compact = (n: number) => n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n)
export const score1 = (v: number) => `${formatTruncCompact(v, 1)}%`
// the build score's grade colour, matching the card's score
export const scoreInk = (v: number) => ({ color: getBuildEvaluationTone(v).color })
export const pct1 = (v: number) => `${formatTruncCompact(v, 1)}%`
export const cmp = (n: number) => n >= 1e6 ? `${formatTruncCompact(n / 1e6, 2)}M` : n >= 1e3 ? `${formatTruncCompact(n / 1e3, 1)}K` : formatTruncCompact(n, 0)
export const counted = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)

// a rank as the share of its board above it: "Top 0.25%"
export function topText(rank: number, of: number): string {
  const p = rank / Math.max(1, of) * 100
  return `Top ${p < 0.1 ? p.toFixed(3) : p < 1 ? p.toFixed(2) : p.toFixed(1)}%`
}

export const dayText = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

// "4h" / "2d" since a moment
export function agoText(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - at) / 60000))
  if (m < 60) return `${Math.max(1, m)}m`
  const h = Math.round(m / 60)
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`
}

export const regionOf = (uid: string | null, region: string | null) => region ?? (uid ? uid[0] : null)
// a hidden uid has no text at all: nothing says one is being withheld
export const uidText = (uid: string | null) => uid ? `UID ${uid}` : null
export const monthDay = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
export const regionCode = (region: string | null) => region && SERVERS[region] ? SERVERS[region].code : null
