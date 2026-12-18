/*
  Author: Runor Ewhro
  description: the page's scroll container, its sticky bars, the reduced motion setting, and the hooks for scrolling,
               keys and typing.
*/

import { useEffect, useLayoutEffect, useRef, useState, type DependencyList } from 'react'
import { isDtblVntTgt } from '@/shared/lib/isEditableEventTarget'

// the app's scroll container: main content scrolls, and the window does not
export const scroller = (): HTMLElement | null => document.querySelector('.main-content')

// the root font size in px, used to size the hover layers and lists
export const remPx = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

// whether reduced motion is set, in the app's settings or the system's
export const reduced = () => document.documentElement.classList.contains('reduce-animation') || document.documentElement.classList.contains('no-entrance-anim')

// the sticky bars that can cover an element: sticky elements before it among its ancestors' children. others are in a
// box that ends before the element
export function coversOf(el: HTMLElement, s: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let a: HTMLElement | null = el; a && a !== s; a = a.parentElement) {
    for (let c = a.previousElementSibling; c; c = c.previousElementSibling) {
      if (c instanceof HTMLElement && getComputedStyle(c).position === 'sticky') out.push(c)
    }
  }
  return out
}

// the page's top edge under those bars, in viewport px: each bar's stuck position is its `top` below the scroller
// edge, at its folded height (a bar that folds on scroll publishes its remaining fold in data-fold)
export function underBars(covers: HTMLElement[], s: HTMLElement): number {
  const top = s.getBoundingClientRect().top
  return covers.reduce((y, c) => Math.max(y, top + (parseFloat(getComputedStyle(c).top) || 0)
    + c.offsetHeight - (parseFloat(c.dataset.fold ?? '') || 0)), top)
}

// scrolls the page until an element is just under the sticky bars above it
export function scrollUnder(el: HTMLElement, { gap = 0, instant = false }: { gap?: number; instant?: boolean } = {}) {
  const s = scroller()
  if (!s) return
  const y = s.scrollTop + el.getBoundingClientRect().top - underBars(coversOf(el, s), s) - gap
  s.scrollTo({ top: Math.max(0, y), behavior: instant || reduced() ? 'auto' : 'smooth' })
}

// calls `onFrame` once per frame while the page scrolls (and on resize when requested), and once when the deps change
export function useScrollFrame(onFrame: () => void, deps: DependencyList, { resize = false }: { resize?: boolean } = {}) {
  useEffect(() => {
    const s = scroller()
    let frame = 0
    const soon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; onFrame() }) }
    s?.addEventListener('scroll', soon, { passive: true })
    if (resize) window.addEventListener('resize', soon)
    onFrame()
    return () => {
      cancelAnimationFrame(frame)
      s?.removeEventListener('scroll', soon)
      if (resize) window.removeEventListener('resize', soon)
    }
    // the caller lists the values onFrame reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, resize])
}

// a page's keyboard shortcuts: calls the latest handler for every key press outside text fields and `ignore`; `on`
// pauses them
export function useKeys(onKey: (event: KeyboardEvent) => void, { on = true, ignore, capture = false }: { on?: boolean; ignore?: string; capture?: boolean } = {}) {
  const latest = useRef(onKey)
  useLayoutEffect(() => { latest.current = onKey })
  useEffect(() => {
    if (!on) return
    const key = (event: KeyboardEvent) => {
      if (isDtblVntTgt(event.target)) return
      if (ignore && event.target instanceof Element && event.target.closest(ignore)) return
      latest.current(event)
    }
    window.addEventListener('keydown', key, capture)
    return () => window.removeEventListener('keydown', key, capture)
  }, [on, ignore, capture])
}

// a value once it has stopped changing for `ms`
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return settled
}
