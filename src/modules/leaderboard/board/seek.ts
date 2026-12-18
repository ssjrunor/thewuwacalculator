/*
  Author: Runor Ewhro
  description: parses the targets of the board's find field: a rank ("#500"), the edge of a share ("10%", "top 10%")
               or the viewer's own build ("me").
*/

import { clamp } from '../core/motion'
import { grp, share } from '../core/text'

// a find-field target: a rank ("#500"), the edge of a share ("10%", "top 10%") or the viewer's build ("me")
type Seek = { kind: 'rank' | 'share' | 'me'; rank: number; label: string }
export function seekOf(q: string, n: number, mine: number | null): Seek | null {
  const s = q.trim().toLowerCase()
  if (!n) return null
  const r = /^#\s*(\d{1,7})$/.exec(s)
  if (r) { const rank = clamp(Number(r[1]), 1, n); return { kind: 'rank', rank, label: `Go to #${grp(rank)}, top ${share(rank, n)}%` } }
  const p = /^(?:top\s*)?(\d{1,3}(?:\.\d{1,3})?)\s*%$/.exec(s)
  if (p && Number(p[1]) > 0 && Number(p[1]) <= 100) {
    // the last build inside that share
    const rank = clamp(Math.floor(n * Number(p[1]) / 100 + 1e-9), 1, n)
    return { kind: 'share', rank, label: `Go to the edge of the top ${p[1]}%, #${grp(rank)}` }
  }
  if ((s === 'me' || s === 'you') && mine) return { kind: 'me', rank: mine, label: `Go to your build, top ${share(mine, n)}%` }
  return null
}
