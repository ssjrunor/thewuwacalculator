/*
  Author: Runor Ewhro
  description: the whole list as a line under the stuck Builds bar, with the rows in view, the viewer's build and the
               top % marks; a press or drag scrolls the list. BoardView paint writes the positions to the DOM on every
               scroll.
*/

import { useRef, type PointerEvent, type RefObject } from 'react'
import { clamp } from '../core/motion'
import { grp } from '../core/text'

// the top % marks
const CUTS = [1, 5, 10, 25, 50]

export function BoardScrollbar({ n, filtered, mine, lineRef, winRef, meRef, onGo }: {
  n: number
  filtered: boolean
  // the viewer's board rank
  mine: number | null
  lineRef: RefObject<HTMLDivElement | null>
  winRef: RefObject<HTMLElement | null>
  meRef: RefObject<HTMLElement | null>
  onGo: (rank: number) => void
}) {
  const dragging = useRef(false)
  const lineGo = (event: PointerEvent<HTMLDivElement>) => {
    const el = lineRef.current
    if (!el || !n) return
    const box = el.getBoundingClientRect(), x = clamp((event.clientX - box.left) / Math.max(1, box.width))
    const mark = [...el.querySelectorAll<HTMLElement>('.bline-pc')].find((m) => Math.abs(m.getBoundingClientRect().left - event.clientX) <= 4)
    onGo(mark ? Number(mark.dataset.r) : 1 + x * (n - 1))
  }
  return (
        <div className="bline" ref={lineRef}
          onPointerDown={(event) => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); dragging.current = true; lineGo(event) }}
          onPointerMove={(event) => { if (dragging.current) lineGo(event) }}
          onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}>
          <i className="bline-win" ref={winRef} />
          <i className="bline-me" ref={meRef} title={mine != null ? `your build, #${grp(mine)}` : undefined} />
          {!filtered && n >= 20 ? CUTS.map((c, k) => {
            const edge = (p: number) => Math.max(1, Math.floor(n * p / 100 + 1e-9)), r = edge(c), from = k ? edge(CUTS[k - 1]) : 0
            return <i key={c} className="bline-pc" data-r={r} data-from={from} title={`the edge of the top ${c}%, #${grp(r)}`}><b>{c}%</b></i>
          }) : null}
        </div>
  )
}
