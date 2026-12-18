/*
  Author: Runor Ewhro
  description: the ring dial of a board without a picture: one score line per drawn build, written directly to the DOM
               because hover updates them every frame.
*/

import { clamp, eout, lerp } from '../core/motion'
import { reduced } from '../core/dom'
import { RING, type Tick } from './dial'
import { foldDeg } from './StatRadar'

// a position on the ring's arc: line i of N at radius r, the arc running 340 degrees from the top
const ang = (i: number, N: number) => (270 + i / N * 340) * Math.PI / 180
export const polarAt = (i: number, N: number, r: number): [number, number] => [RING.cx + Math.cos(ang(i, N)) * r, RING.cy + Math.sin(ang(i, N)) * r]

const ENDS = ['x1', 'y1', 'x2', 'y2']

// the ring's score lines; f is the fold onto the spokes of the stats view
export class RingDial {
  ticks: Tick[] = []
  G = 0
  F = 0
  fraf = 0
  hov = -1
  cache: number[][] = []
  raf = 0
  sc: HTMLElement
  tip: HTMLElement
  constructor(sc: HTMLElement, tip: HTMLElement) { this.sc = sc; this.tip = tip }

  tickXY(i: number) {
    const { cx, cy, r0, L } = RING
    const N = this.ticks.length, it = this.ticks[i], gi = eout(clamp(this.G * 1.7 - i / N * .7))
    const fi = this.F && eout(clamp(this.F * 1.2 - i / N * .2)), deg = 270 + i / N * 340
    const a = lerp(deg, foldDeg(deg), fi) * Math.PI / 180, l = (8 + it.v * L) * gi * (1 - fi), c = Math.cos(a), s = Math.sin(a)
    return [cx + c * r0, cy + s * r0, cx + c * (r0 + l), cy + s * (r0 + l)]
  }

  draw() {
    this.cache = this.ticks.map((_, i) => this.tickXY(i))
    this.sc.querySelectorAll('.t').forEach((ln, i) => this.cache[i]?.forEach((v, k) => ln.setAttribute(ENDS[k], v.toFixed(1))))
    if (this.hov >= 0) this.placeTip()
  }

  grow() {
    cancelAnimationFrame(this.raf)
    if (reduced()) { this.G = 1; this.draw(); return }
    const t0 = performance.now(), g0 = this.G
    const step = (t: number) => {
      this.G = lerp(g0, 1, eout(clamp((t - t0) / 950)))
      this.draw()
      if (this.G < 1) this.raf = requestAnimationFrame(step)
    }
    this.raf = requestAnimationFrame(step)
  }

  fold(to: 0 | 1) {
    cancelAnimationFrame(this.fraf)
    if (reduced()) { this.F = to; this.draw(); return }
    const t0 = performance.now(), f0 = this.F, ms = to ? 620 : 700
    const step = (t: number) => {
      this.F = lerp(f0, to, clamp((t - t0) / ms))
      this.draw()
      if (this.F !== to) this.fraf = requestAnimationFrame(step)
    }
    this.fraf = requestAnimationFrame(step)
  }

  hit(x: number, y: number): number {
    const N = this.ticks.length
    if (!N || this.F) return -1
    const { cx, cy, r0, L } = RING
    const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy)
    if (r < r0 - 14 || r > r0 + L + 40) return -1
    const a = ((Math.atan2(dy, dx) * 180 / Math.PI) - 270 + 720) % 360
    if (a > 346) return -1
    return clamp(Math.round(a / 340 * N), 0, N - 1)
  }

  placeTip() {
    const c = this.cache[this.hov]
    if (!c) return
    const w = this.tip.offsetWidth
    this.tip.style.transform = `translate(${(c[2] >= RING.cx ? c[2] + 14 : c[2] - 14 - w).toFixed(0)}px,${(c[3] - 16).toFixed(0)}px)`
  }
}
