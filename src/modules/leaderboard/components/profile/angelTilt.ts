/*
  Author: Runor Ewhro
  description: eases an angel's namecard and chip toward the pointer by writing --mx/--my (-1 to 1) on the element;
               the turn itself is css (leaderboard-angel.css, .agb), and the hover card uses its own lean
               (Preview.tsx).
*/

import { reduced } from '../../model/listed'
import { addFrameEffect, pointer, wakeFrame } from '../../hover/pointer'

interface Tilted { el: HTMLElement; visible: boolean; mx: number; my: number; r: DOMRect | null }

const tilted = new Map<HTMLElement, Tilted>()
let seen: IntersectionObserver | null = null
let removeEffect: (() => void) | null = null

// the shared frame (hover/pointer.ts): every card in view measured first, then every turn written
const effect = {
  read() {
    for (const m of tilted.values()) m.r = m.visible ? m.el.getBoundingClientRect() : null
  },
  write() {
    let again = false
    for (const m of tilted.values()) {
      const r = m.r
      if (!r) continue
      const over = pointer.on && pointer.x >= r.left && pointer.x <= r.right && pointer.y >= r.top && pointer.y <= r.bottom
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, dx = pointer.x - cx, dy = pointer.y - cy
      // a full turn under the pointer, a little toward it nearby, flat beyond
      const near = !pointer.on ? 0 : over ? 1 : .35 * Math.exp(-Math.max(0, Math.hypot(dx, dy) - Math.max(r.width, r.height) / 2) / 240)
      const tx = Math.max(-1, Math.min(1, dx / Math.max(r.width / 2, 60))) * near
      const ty = Math.max(-1, Math.min(1, dy / Math.max(r.height / 2, 40))) * near
      const k = reduced() ? 1 : .14
      const mx = m.mx + (tx - m.mx) * k, my = m.my + (ty - m.my) * k
      const done = Math.abs(tx - mx) < .002 && Math.abs(ty - my) < .002
      const nx = done ? tx : mx, ny = done ? ty : my
      // a card already at rest writes nothing
      if (nx !== m.mx || ny !== m.my) {
        m.mx = nx; m.my = ny
        m.el.style.setProperty('--mx', m.mx.toFixed(3))
        m.el.style.setProperty('--my', m.my.toFixed(3))
      }
      again ||= !done
    }
    return again
  },
}

function listen() {
  if (seen) return
  seen = new IntersectionObserver((entries) => {
    for (const e of entries) { const m = tilted.get(e.target as HTMLElement); if (m) m.visible = e.isIntersecting }
    wakeFrame()
  })
}

// a ref for an angel's namecard or chip: it turns toward the pointer while it is in view
export function tiltRef(el: HTMLElement | null): (() => void) | undefined {
  if (!el || typeof IntersectionObserver === 'undefined') return undefined
  listen()
  tilted.set(el, { el, visible: false, mx: 0, my: 0, r: null })
  seen?.observe(el)
  removeEffect ??= addFrameEffect(effect)
  return () => {
    tilted.delete(el)
    seen?.unobserve(el)
    if (!tilted.size) { removeEffect?.(); removeEffect = null }
  }
}
