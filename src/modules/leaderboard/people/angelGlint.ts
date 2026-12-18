/*
  Author: Runor Ewhro
  description: the shared timer of angels' light effects, which run in step for surfaces in view and pause out of
               view.
*/

// interval between glints of the angels in view
const BEAT_MS = 8_000
// the duration of one glint across the name and the mark (agn-glint, agm-glint)
const SWEEP_MS = 2_000

interface Surface { visible: boolean; entry: boolean; timer: number }

const surfaces = new Map<Element, Surface>()
const lights = new Set<Element>()
let seen: IntersectionObserver | null = null
let beat = 0

const still = () => document.documentElement.classList.contains('reduce-animation')

function glint(el: Element, s: Surface) {
  if (still()) return
  window.clearTimeout(s.timer)
  el.classList.add('agg')
  // remove the class after the sweep, so the next one restarts the animation
  s.timer = window.setTimeout(() => el.classList.remove('agg'), SWEEP_MS + 100)
}

function tick() {
  for (const [el, s] of surfaces) if (s.visible) glint(el, s)
}

function observer(): IntersectionObserver {
  seen ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      const s = surfaces.get(e.target)
      if (s) {
        s.visible = e.isIntersecting
        // play a glint when the hover card opens
        if (s.visible && s.entry) { s.entry = false; glint(e.target, s) }
      }
      if (lights.has(e.target)) e.target.classList.toggle('agz', !e.isIntersecting)
    }
  })
  return seen
}

function keepBeat() {
  if (surfaces.size && !beat) beat = window.setInterval(tick, BEAT_MS)
  if (!surfaces.size && beat) { window.clearInterval(beat); beat = 0 }
}

// registers an angel's mark: its surface (the nearest `.ang`) joins the timer while in view, and `entry` also plays
// it on first show. returns the cleanup
export function addGlint(mark: Element, entry = false): () => void {
  const el = mark.closest('.ang')
  if (!el || typeof IntersectionObserver === 'undefined' || surfaces.has(el)) return () => {}
  surfaces.set(el, { visible: false, entry, timer: 0 })
  observer().observe(el)
  keepBeat()
  return () => {
    const s = surfaces.get(el)
    if (s) window.clearTimeout(s.timer)
    surfaces.delete(el)
    seen?.unobserve(el)
    keepBeat()
  }
}

// registers an angel's turning light, which runs while in view; returns the cleanup
export function addLight(el: Element): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  lights.add(el)
  observer().observe(el)
  return () => { lights.delete(el); seen?.unobserve(el) }
}
