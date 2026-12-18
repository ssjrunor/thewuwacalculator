/*
  Author: Runor Ewhro
  description: the activity strip's local days, today last, split into two-hour cells with their uploads, #1s and the
               viewer's own uploads.
*/

import { ACTIVITY_DAYS } from '../core/api/queries'
import { dayKey } from '../core/text'

interface Cell { entries: number; tops: number; me: boolean }
export interface Day { key: string; t: number; entries: number; tops: number; cells: Cell[] }
// a day has twelve two-hour cells
const CELLS = 12
export const clock = (h: number) => `${String(h).padStart(2, '0')}:00`

// the strip counts every upload from the server's quarter hours (`slots`); `rows` are only the newest few, read for
// the viewer's own uploads
export function daysOf<R extends { at: number }>(slots: Array<{ at: number; entries: number; tops: number }>, rows: R[], mine: (row: R) => boolean): Day[] {
  const end = new Date(); end.setHours(0, 0, 0, 0)
  const out: Day[] = []
  // step by calendar day, so daylight saving changes do not repeat a date
  for (const c = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (ACTIVITY_DAYS - 1)); c <= end; c.setDate(c.getDate() + 1)) {
    out.push({ key: dayKey(c.getTime()), t: c.getTime(), entries: 0, tops: 0, cells: Array.from({ length: CELLS }, () => ({ entries: 0, tops: 0, me: false })) })
  }
  const byKey = new Map(out.map((d) => [d.key, d]))
  const cellOf = (at: number) => {
    const d = byKey.get(dayKey(at))
    return d ? { d, x: d.cells[Math.floor(new Date(at).getHours() / 2)] } : null
  }
  for (const slot of slots) {
    const hit = cellOf(slot.at)
    if (!hit) continue
    hit.d.entries += slot.entries; hit.d.tops += slot.tops
    hit.x.entries += slot.entries; hit.x.tops += slot.tops
  }
  for (const x of rows) if (mine(x)) { const hit = cellOf(x.at); if (hit) hit.x.me = true }
  return out
}
