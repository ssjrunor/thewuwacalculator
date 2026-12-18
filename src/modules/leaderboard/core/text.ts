/*
  Author: Runor Ewhro
  description: text formatting for numbers, shares, dates, uids and names. simulation values (damage, stats, scores,
               shares) are truncated.
*/

import { formatTrunc, formatTruncCompact } from '@/shared/lib/number'

export const grp = (n: number) => formatTrunc(n)
// a compact count: 940, 2.8k, 14k, 1.4m
export const compact = (n: number) => n >= 1e6 ? `${+(n / 1e6).toFixed(1)}m` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n)
// a score or share with one decimal: "84.3%"
export const pct1 = (v: number) => `${formatTruncCompact(v, 1)}%`
export const cmp = (n: number) => n >= 1e6 ? `${formatTruncCompact(n / 1e6, 2)}M` : n >= 1e3 ? `${formatTruncCompact(n / 1e3, 1)}K` : formatTruncCompact(n, 0)

// the share of a board at or above a rank for "top x%": "24", "4.2", "0.37", "0.004". rounded up, so a top 24% build
// does not show 23; smaller shares have up to three decimals, without trailing zeros, at least 0.001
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

export const hm = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
export const dayLabel = (at: number) => new Date(at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
export const dayText = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
export const monthDay = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
// the key of a local calendar day
export const dayKey = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

// "4 min ago" / "2 h ago" since a moment
export function agoLong(at: number, now = Date.now()): string {
  const m = Math.round((now - at) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`
}

// "4h" / "2d" since a moment
export function agoText(at: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - at) / 60000))
  if (m < 60) return `${Math.max(1, m)}m`
  const h = Math.round(m / 60)
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`
}

export const fmtUid = (uid: string) => uid.replace(/(\d{3})(?=\d)/g, '$1 ')

// the letter shown for a name without an avatar: its first whole character, since a styled letter or an emoji has two
// string positions
export const initialOf = (name: string | null | undefined): string => [...(name ?? '').trim()][0]?.toUpperCase() ?? '?'

// the name a row shows for a player; anonymous players show that word alone
export const playerName = (who: { name?: string | null; anonymous?: boolean }): string =>
  who.anonymous ? 'anon' : who.name ?? 'Unnamed'
