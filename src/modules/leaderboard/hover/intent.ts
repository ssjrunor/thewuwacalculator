/*
  Author: Runor Ewhro
  description: one pointer reader for every leaderboard hover surface (the name previews, the kit cards, the stat
               panel). a surface opens only once the pointer rests on one of its targets for that surface's delay, so
               a pointer passing over a list on its way somewhere opens nothing and asks the service for nothing. once
               a surface shows a card, its next target swaps in at once. a press, a scroll or Escape closes every
               surface, and opening one closes the others.
*/

export interface HoverSurface {
  // its targets, inside the leaderboard (`.lbs`)
  selector: string
  // how long the pointer rests on a target before a closed surface opens, ms
  delay: number
  // whether it shows a card now; an open surface takes its next target at once
  isOpen(): boolean
  // the pointer rests on a target (or reached one while open); x and y are the pointer's
  open(el: HTMLElement, x: number, y: number): void
  // the pointer left a target the surface was opened on or asked about
  leave(el: HTMLElement): void
  // the pointer moved while the surface is open
  move?(x: number, y: number): void
  // shut at once: a press, a scroll, Escape, another surface opening
  close(): void
  // a target reached by keyboard focus; without it, focus opens nothing
  focus?(el: HTMLElement): void
}

// the pointer is passing, not resting, while faster than this (px per ms)
const PASSING = 0.45

const surfaces = new Set<HoverSurface>()
let attached = false
let selector = ''

// the target being rested on, and since when the pointer has been slow over it
let pending: { el: HTMLElement; s: HoverSurface; since: number; timer: number } | null = null
const last = { x: 0, y: 0, t: 0 }

const surfaceOf = (el: HTMLElement): HoverSurface | null => {
  for (const s of surfaces) if (el.matches(s.selector)) return s
  return null
}
const targetOf = (node: EventTarget | null): HTMLElement | null =>
  selector ? ((node as Element | null)?.closest?.(selector) as HTMLElement | null) ?? null : null

function cancel() {
  if (pending) window.clearTimeout(pending.timer)
  pending = null
}

function openNow(el: HTMLElement, s: HoverSurface) {
  for (const other of surfaces) if (other !== s && other.isOpen()) other.close()
  s.open(el, last.x, last.y)
}

function arm() {
  const p = pending
  if (!p) return
  window.clearTimeout(p.timer)
  const left = p.since + p.s.delay - performance.now()
  if (left > 0) { p.timer = window.setTimeout(arm, left); return }
  pending = null
  if (p.el.isConnected) openNow(p.el, p.s)
}

export function closeHovers() {
  cancel()
  for (const s of surfaces) if (s.isOpen()) s.close()
}

const over = (e: PointerEvent) => {
  if (e.pointerType === 'touch') return
  const el = targetOf(e.target)
  if (!el) return
  const s = surfaceOf(el)
  if (!s) return
  last.x = e.clientX; last.y = e.clientY
  if (s.isOpen()) { cancel(); openNow(el, s); return }
  if (pending?.el === el) return
  cancel()
  pending = { el, s, since: performance.now(), timer: 0 }
  arm()
}

const out = (e: PointerEvent) => {
  const el = targetOf(e.target)
  if (!el || el.contains(e.relatedTarget as Node | null)) return
  if (pending?.el === el) cancel()
  surfaceOf(el)?.leave(el)
}

const move = (e: PointerEvent) => {
  const now = performance.now()
  const speed = Math.hypot(e.clientX - last.x, e.clientY - last.y) / Math.max(1, now - last.t)
  last.x = e.clientX; last.y = e.clientY; last.t = now
  // a pointer still passing over the target restarts its rest
  if (pending && speed > PASSING) { pending.since = now; arm() }
  for (const s of surfaces) if (s.move && s.isOpen()) s.move(e.clientX, e.clientY)
}

const key = (e: KeyboardEvent) => { if (e.key === 'Escape') closeHovers() }

const focusIn = (e: FocusEvent) => {
  const el = targetOf(e.target)
  if (!el?.matches(':focus-visible')) return
  const s = surfaceOf(el)
  if (s?.focus) { cancel(); for (const other of surfaces) if (other !== s && other.isOpen()) other.close(); s.focus(el) }
}
const focusOut = (e: FocusEvent) => { const el = targetOf(e.target); if (el) surfaceOf(el)?.leave(el) }

function attach(on: boolean) {
  if (on === attached) return
  attached = on
  const m = on ? document.addEventListener.bind(document) : document.removeEventListener.bind(document)
  m('pointerover', over as EventListener)
  m('pointerout', out as EventListener)
  m('pointermove', move as EventListener, { passive: true })
  m('pointerdown', closeHovers, { capture: true })
  m('scroll', closeHovers, { capture: true, passive: true })
  m('keydown', key as EventListener)
  m('focusin', focusIn as EventListener)
  m('focusout', focusOut as EventListener)
}

// adds a surface while its layer is mounted; returns its removal
export function addHoverSurface(s: HoverSurface): () => void {
  surfaces.add(s)
  selector = [...surfaces].map((x) => x.selector.split(',').map((part) => `.lbs ${part.trim()}`).join(', ')).join(', ')
  attach(true)
  return () => {
    surfaces.delete(s)
    if (pending?.s === s) cancel()
    selector = [...surfaces].map((x) => x.selector.split(',').map((part) => `.lbs ${part.trim()}`).join(', ')).join(', ')
    if (!surfaces.size) attach(false)
  }
}

// the one read ahead being waited on: a pointer rests on one link at a time
let resting = 0

// a link's props that start `ready` once the pointer rests on it (or focus reaches it), for reads ahead of a visit. a
// pointer passing over the link asks for nothing
export function restingOn(ready: () => void, delay = 110) {
  const stop = () => { window.clearTimeout(resting); resting = 0 }
  return {
    onPointerEnter: (e: { pointerType: string }) => {
      if (e.pointerType === 'touch') return
      stop()
      resting = window.setTimeout(() => { resting = 0; ready() }, delay)
    },
    onPointerLeave: stop,
    onFocus: ready,
  }
}
