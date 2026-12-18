/*
  Author: Runor Ewhro
  description: marks the leaderboard's full-width sticky bars while they are stuck, for their backdrop.
*/


import { useEffect } from 'react'
import { scroller } from '../core/dom'

// the sticky bars with a window-wide backdrop (a ::before). the board's Builds bar (.stk) has its own watcher in
// BoardView, because it changes more when stuck
const BARS = '.lbs :is(.chb, .av-bar, .av-bar + .colh, .av-bar + .pf-room > .colh, .day)'

// a bar's sticky offset in px, read once per bar and again after a resize
let offsets = new WeakMap<HTMLElement, number>()
const offsetOf = (el: HTMLElement): number => {
  let at = offsets.get(el)
  if (at === undefined) {
    at = parseFloat(getComputedStyle(el).top) || 0
    offsets.set(el, at)
  }
  return at
}

// a bar is stuck when the page has scrolled and the bar is at or above its sticky offset; read every rect before
// writing attributes, for one layout per check
export function useStuckBars(): void {
  useEffect(() => {
    const s = scroller(), root = s?.querySelector<HTMLElement>('.lbs'), head = document.querySelector<HTMLElement>('.ax-head')
    if (!s || !root) return
    let frame = 0
    const check = () => {
      frame = 0
      const top = s.getBoundingClientRect().top, scrolled = s.scrollTop > 0
      const bars = [...s.querySelectorAll<HTMLElement>(BARS)]
      const stuck = bars.map((el) => scrolled && el.getBoundingClientRect().top - top <= offsetOf(el) + .5)
      bars.forEach((el, i) => { if (el.hasAttribute('data-stuck') !== stuck[i]) el.toggleAttribute('data-stuck', stuck[i]) })
      if (head && head.hasAttribute('data-stuck') !== scrolled) head.toggleAttribute('data-stuck', scrolled)
    }
    const soon = () => { if (!frame) frame = requestAnimationFrame(check) }
    const onResize = () => { offsets = new WeakMap(); soon() }
    // content that loads or folds moves bars without a scroll
    const grew = new ResizeObserver(soon)
    grew.observe(root)
    s.addEventListener('scroll', soon, { passive: true })
    window.addEventListener('resize', onResize)
    check()
    return () => {
      cancelAnimationFrame(frame)
      grew.disconnect()
      s.removeEventListener('scroll', soon)
      window.removeEventListener('resize', onResize)
      head?.removeAttribute('data-stuck')
    }
  }, [])
}
