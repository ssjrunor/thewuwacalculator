/*
  Author: Runor Ewhro
  description: the shared timing of angels' light effects: names and marks in view catch the light on one beat, and a
               surface out of view skips the beat and stops its turning light until it shows again.
*/

// how often the angels in view catch the light
const BEAT_MS = 8_000
// one sweep across the name and the mark (agn-glint, agm-glint)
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
  // the class comes off after the sweep, so the next beat starts it again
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
        // a surface that opens to show itself (the hover card) catches the light as it arrives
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

// an angel's mark: its surface (the nearest `.ang`, holding the name beside it) joins the beat while it shows.
// `entry`: it also catches the light when it first shows. returns the removal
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

// an angel's turning light: it turns only while it shows. returns the removal
export function addLight(el: Element): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {}
  lights.add(el)
  observer().observe(el)
  return () => { lights.delete(el); seen?.unobserve(el) }
}
