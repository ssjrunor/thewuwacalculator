/*
  Author: Runor Ewhro
  description: the open build row, stored in ?build= for links; opening another row closes the first. a page opened
               through such a link scrolls to the row, under the sticky bars.
*/

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { scroller } from '../core/dom'

// the build last opened by hand and its time, excluded from the arrival scroll; with the time, an effect that runs
// twice (strict mode) skips it both times while a later visit by link scrolls
let mine: { id: string | null; at: number } = { id: null, at: 0 }

// the open row, a setter and a row's toggle. the functions are stable for the page's lifetime, so opening a row does
// not render the others
export function useOpen(): [string | null, (buildId: string | null) => void, (buildId: string) => void] {
  const [params, setParams] = useSearchParams()
  const open = params.get('build')
  const now = useRef({ open, setParams })
  useLayoutEffect(() => { now.current = { open, setParams } }, [open, setParams])
  const set = useCallback((buildId: string | null) => {
    mine = { id: buildId, at: performance.now() }
    now.current.setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (buildId) next.set('build', buildId); else next.delete('build')
      return next
    }, { replace: true })
  }, [])
  const toggle = useCallback((buildId: string) => set(now.current.open === buildId ? null : buildId), [set])
  useEffect(() => {
    if (!open || (open === mine.id && performance.now() - mine.at < 1000)) return
    return arrive(open)
  }, [open])
  return [open, set, toggle]
}

// the sticky bars that cover a row: sticky elements before it among its ancestors' children; others are in a box that
// ends before the row
function coversOf(row: HTMLElement, s: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let a: HTMLElement | null = row; a && a !== s; a = a.parentElement) {
    for (let c = a.previousElementSibling; c; c = c.previousElementSibling) {
      if (c instanceof HTMLElement && getComputedStyle(c).position === 'sticky') out.push(c)
    }
  }
  return out
}

// waits for the row, then scrolls it under the sticky bars until the layout is stable, measuring the bars every frame
// because rows load late; the viewer's own scroll, click or key stops it. returns the cancel function
function arrive(id: string): () => void {
  const s = scroller()
  if (!s) return () => undefined
  let raf = 0, found = 0, covers: HTMLElement[] = []
  const t0 = performance.now()
  const stop = () => {
    cancelAnimationFrame(raf)
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.removeEventListener(type, stop, true)
  }
  for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) window.addEventListener(type, stop, { capture: true, passive: true })
  const tick = (now: number) => {
    const row = s.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)
    if (!row) {
      if (now - t0 > 8000) return stop()
      raf = requestAnimationFrame(tick)
      return
    }
    if (!found) { found = now; covers = coversOf(row, s) }
    const top = s.getBoundingClientRect().top
    // each bar's stuck position: its `top` below the scroller edge, at its folded height (a bar that folds on scroll
    // publishes its remaining fold in data-fold)
    const under = covers.reduce((y, c) => Math.max(y, top + (parseFloat(getComputedStyle(c).top) || 0)
      + c.offsetHeight - (parseFloat(c.dataset.fold ?? '') || 0)), top)
    const delta = row.getBoundingClientRect().top - under
    if (Math.abs(delta) >= 1) s.scrollTop += delta
    if (now - found > 1200) return stop()
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return stop
}
