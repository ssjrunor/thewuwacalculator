/*
  Author: Runor Ewhro
  description: a board as one virtualized list of every build: rows near the view are rendered, and the rest is
               spacing of the same height. an unloaded row shows its rank from its position, and the open row's
               measured height stays reserved outside the view.
*/

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BuildRow } from '../build/BuildRow'
import { rowColumns } from '../build/cells'
import { Standing } from '../core/ui/marks'
import { remPx, scroller, useScrollFrame } from '../core/dom'
import { type Listed } from '../core/rows'

// distance past the view within which rows are drawn, in px
const OVERSCAN = 700
// a row is 2.9rem (.lbs .row)
const ROW_REM = 2.9

export interface ListApi {
  // the list's top in the scroller's content, px
  top: () => number
  // top offset of row i within the list, in px
  off: (i: number) => number
}

interface Props {
  // row count of this list (the board, or the rows matching its filters)
  n: number
  // incremented when a page loads
  ver: number
  rowAt: (i: number) => Listed | null
  // request the pages that cover rows first to last
  need: (first: number, last: number) => void
  open: string | null
  onToggle: (buildId: string) => void
  // the last rank jumped to, whose row is highlighted once
  flash: number | null
  // the row's bar length for a score, 0 to 100
  bar: (score: number) => number
  // the depth of the sticky bars over the list, px from the scroller's top
  cover: () => number
  // the first and last positions in view (1 for the first row), reported on scroll
  onRange: (a: number, b: number) => void
  // pass the list's measurements to the parent for jumps
  bind: (api: ListApi) => void
}


function Placeholder({ rank, total }: { rank: number; total: number }) {
  return (
    <div className="row brow ph" style={{ gridTemplateColumns: rowColumns({}) }} aria-hidden>
      <Standing x={{ rank, total }} />
      <i className="k-ph" style={{ width: '42%' }} /><i className="k-ph" style={{ width: '1.2rem' }} /><i className="k-ph" style={{ width: '3.6rem' }} />
      <i className="k-ph" style={{ width: '2.4rem' }} /><i className="k-ph" style={{ width: '4rem' }} /><i className="k-ph r" />
      <i className="k-ph r" /><i className="k-ph r" /><i className="k-ph r" /><i className="k-ph r" />
    </div>
  )
}

export const BoardList = memo(function BoardList({ n, ver, rowAt, need, open, onToggle, flash, bar, cover, onRange, bind }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [rh, setRh] = useState(() => remPx() * ROW_REM)
  const [win, setWin] = useState<[number, number]>([0, Math.min(n, 40) - 1])
  // the open row's index while it is rendered, and its body's last measured height while it is not
  let oi = -1
  if (open) for (let i = win[0]; i <= win[1]; i++) if (rowAt(i)?.buildId === open) { oi = i; break }
  const [expanded, setExpanded] = useState<{ id: string | null; i: number; h: number }>({ id: null, i: -1, h: 0 })
  const mine = expanded.id === open && open != null
  const ki = oi >= 0 ? oi : mine ? expanded.i : -1, ex = mine ? expanded.h : 0

  const off = useCallback((i: number) => i * rh + (ki >= 0 && i > ki ? ex : 0), [rh, ki, ex])
  const at = useCallback((y: number) => {
    if (y <= 0) return 0
    const i = ki < 0 || y < (ki + 1) * rh ? Math.floor(y / rh) : y < (ki + 1) * rh + ex ? ki : Math.floor((y - ex) / rh)
    return Math.min(Math.max(0, n - 1), i)
  }, [rh, ki, ex, n])
  const top = useCallback(() => {
    const s = scroller(), el = host.current
    return s && el ? el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop : 0
  }, [])
  useLayoutEffect(() => { bind({ top, off }) }, [bind, top, off])

  // update the rows to draw and the rows in view on scroll
  const updateRange = useCallback(() => {
    const s = scroller()
    if (!s || !n) return
    const y0 = s.scrollTop - top(), seen = y0 + cover(), end = y0 + s.clientHeight
    const first = at(seen - OVERSCAN), last = at(end + OVERSCAN)
    setWin((w) => w[0] === first && w[1] === last ? w : [first, last])
    onRange(at(seen + rh * .5) + 1, at(end - rh * .5) + 1)
  }, [n, top, cover, at, onRange, rh])

  useScrollFrame(updateRange, [updateRange], { resize: true })
  // a root size change alters the row height and the rows in view
  useEffect(() => {
    const onResize = () => setRh(remPx() * ROW_REM)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // a loaded page changes the rows in view while the rank range is unchanged
  useEffect(() => { const f = requestAnimationFrame(updateRange); return () => cancelAnimationFrame(f) }, [ver, updateRange])

  // request the rendered rows' pages after the window stops changing briefly, so a fast drag requests only its final
  // position
  useEffect(() => {
    const t = window.setTimeout(() => need(win[0], win[1]), 70)
    return () => window.clearTimeout(t)
  }, [win, need, ver])

  // the open row's body, measured while it is rendered
  useLayoutEffect(() => {
    if (oi < 0 || !open) return
    const body = host.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(open)}"] + .k-ex`)
    if (!body) return
    const ro = new ResizeObserver(() => {
      const h = body.offsetHeight
      setExpanded((v) => v.id === open && v.i === oi && Math.abs(v.h - h) < .5 ? v : { id: open, i: oi, h })
    })
    ro.observe(body)
    return () => ro.disconnect()
  }, [oi, open])

  const first = Math.min(win[0], Math.max(0, n - 1)), last = Math.min(win[1], n - 1)
  const rows = []
  for (let i = first; i <= last; i++) {
    const x = rowAt(i)
    if (!x) { rows.push(<Placeholder key={`ph${i}`} rank={i + 1} total={n} />); continue }
    rows.push(<BuildRow key={x.buildId} x={x} i={0} open={open === x.buildId} onToggle={onToggle} p={bar(x.score)}
      cls={flash === x.rank ? 'flash' : undefined} />)
  }
  const total = n * rh + (ki >= 0 ? ex : 0)
  return (
    <div className="vl" ref={host} style={{ position: 'relative' }}>
      <div style={{ height: n ? off(first) : 0 }} />
      {n ? rows : null}
      <div style={{ height: n ? Math.max(0, total - off(last + 1)) : 0 }} />
    </div>
  )
})
