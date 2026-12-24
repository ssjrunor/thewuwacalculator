/*
  Author: Runor Ewhro
  description: formats scores, damage, dates, player names and UIDs for leaderboard views.
*/

import { formatTrunc, formatTruncCompact } from '@/shared/lib/number'

export const grp = (n: number) => formatTrunc(n)
// a compact count: 940, 2.8k, 14k, 1.4m
export const compact = (n: number) => n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n)
// a score or share with one decimal: "84.3%"
export const pct1 = (v: number) => `${formatTruncCompact(v, 1)}%`
export const cmp = (n: number) => n >= 1e6 ? `${formatTruncCompact(n / 1e6, 2)}M` : n >= 1e3 ? `${formatTruncCompact(n / 1e3, 1)}K` : formatTruncCompact(n, 0)

// round percentiles up to avoid overstating rank and display at least 0.001%
export function share(rank: number, of: number): string {
  const p = rank / Math.max(1, of) * 100
  const places = p >= 10 ? 0 : p >= 1 ? 1 : p >= .1 ? 2 : 3
  const k = 10 ** places
  // the epsilon absorbs float noise, so an exact share (25 of 100) does not round up a step
  return String(Math.max(1, Math.ceil(p * k - 1e-9)) / k)
}

// "Top 24%" for one share, "Top 24–25%" for a range of ranks
export function shareSpan(a: number, b: number, of: number): string {
  const x = share(a, of), y = share(b, of)
  return x === y ? `Top ${x}%` : `Top ${x}–${y}%`
}

export const entries = (n: number) => n === 1 ? '1 entry' : `${n.toLocaleString('en-US')} entries`
export const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

export { agoLong, agoText, dayKey, dayLabel, dayText, hm, monthDay } from '@/shared/lib/timeText'

export const fmtUid = (uid: string) => uid.replace(/(\d{3})(?=\d)/g, '$1 ')

// use the first Unicode code point for names without an avatar
export const initialOf = (name: string | null | undefined): string => [...(name ?? '').trim()][0]?.toUpperCase() ?? '?'

// the name a row shows for a player; anonymous players show that word alone
export const playerName = (who: { name?: string | null; anonymous?: boolean }): string =>
  who.anonymous ? 'anon' : who.name ?? 'Unnamed'
