/*
  Author: Runor Ewhro
  description: the stats radar as a flat drawing, for the ball to wrap over its surface. the same marks as
               StatRadar's, with circles for its grid: on the ball they are its parallels, and the spokes its
               meridians.
*/

import { clamp } from '../../model/listed'
import { CHART_HALF } from './ballShaders'
import { BALL } from './dial'
import { fanDeg, inTop, spokeDeg, spokeShare, type Axis } from './StatRadar'

export type Rgb = [number, number, number]
export interface BallColors { bg: Rgb; ink: Rgb; res: Rgb; resInk: Rgb }

export const CHART_PX = 1024
const TAU = Math.PI * 2, DEG = Math.PI / 180
const { from, to } = BALL.radar

// grow runs from 0, every mark in the middle, to 1
export function drawChart(x: CanvasRenderingContext2D, axes: Axis[], spoke: number, grow: number, colors: BallColors) {
  const css = (c: Rgb, a: number) => `rgba(${c.map((v) => Math.round(v * 255)).join()}, ${a})`
  const { bg, ink, res, resInk } = colors
  const pt = (deg: number, share: number): [number, number] => {
    const r = from + share * grow * (to - from), an = deg * DEG
    return [Math.cos(an) * r, Math.sin(an) * r]
  }
  const outline = (value: (a: Axis) => number) => {
    axes.forEach((a, j) => x[j ? 'lineTo' : 'moveTo'](...pt(spokeDeg(j), spokeShare(a, value(a)))))
    x.closePath()
  }
  const dot = (p: [number, number], r: number, fill: string) => { x.beginPath(); x.arc(...p, r, 0, TAU); x.fillStyle = fill; x.fill() }
  const stroke = (style: string, width: number) => { x.strokeStyle = style; x.lineWidth = width; x.stroke() }
  const dim = spoke >= 0 ? .45 : 1

  x.setTransform(1, 0, 0, 1, 0, 0)
  x.clearRect(0, 0, CHART_PX, CHART_PX)
  const s = CHART_PX / CHART_HALF / 2
  x.setTransform(s, 0, 0, s, CHART_PX / 2, CHART_PX / 2)
  x.lineJoin = 'round'

  for (const f of [0, .25, .5, .75, 1]) { x.beginPath(); x.arc(0, 0, from + f * (to - from), 0, TAU); stroke(css(ink, f === 1 ? .22 : .14), .8) }
  axes.forEach((_, j) => {
    const an = spokeDeg(j) * DEG
    x.beginPath(); x.moveTo(Math.cos(an) * from, Math.sin(an) * from); x.lineTo(Math.cos(an) * to, Math.sin(an) * to)
    if (j === spoke) stroke(css(resInk, .95), 1.5); else stroke(css(ink, .22), .8)
  })

  x.beginPath(); outline((a) => a.p90); outline((a) => a.p10); x.fillStyle = css(ink, .13); x.fill('evenodd')
  x.beginPath(); outline((a) => a.top); x.moveTo(from, 0); x.arc(0, 0, from, 0, TAU)
  x.fillStyle = css(res, .19 * (.5 + .5 * dim)); x.fill('evenodd')
  x.beginPath(); outline((a) => a.med); x.setLineDash([2.6, 2.8]); stroke(css(ink, .8), 1); x.setLineDash([])
  x.beginPath(); outline((a) => a.top); stroke(css(resInk, dim), 1.7)
  axes.forEach((a, j) => { dot(pt(spokeDeg(j), spokeShare(a, a.top)), 2.5, css(resInk, dim)); stroke(css(bg, dim), .9) })

  const hovered = axes[spoke]
  hovered?.v.forEach((v, i) => {
    const top = inTop(hovered, i)
    dot(pt(fanDeg(spoke, i, top), clamp(spokeShare(hovered, v))), top ? 1.9 : 1.35, top ? css(resInk, 1) : css(ink, .66))
  })
}
