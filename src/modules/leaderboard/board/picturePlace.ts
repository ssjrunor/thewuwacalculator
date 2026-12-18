/*
  Author: Runor Ewhro
  description: positions a board's picture behind the closed head, in the ball, and open over the whole head.
*/

import type { BoardScene } from '../core/game'
import { clamp, lerp } from '../core/motion'
import { BALL, HEAD_H } from './dial'

// a picture's scale and top left corner, in pixels
export interface Place { s: number; x: number; y: number }

// at scale s, the resonator's head as close to (tx, ty) as possible while the picture covers the box
const at = (p: BoardScene, s: number, tx: number, ty: number, w: number, h: number): Place => ({
  s, x: clamp(tx - p.x * p.w * s, w - p.w * s, 0), y: clamp(ty - p.y * p.h * s, h - p.h * s, 0),
})

// how far the picture's lens square reaches from the ball's middle (its side is buildBoardArt.mjs's LENS)
const REACH = 221
export function ballPlace({ lens }: BoardScene): Place {
  const s = REACH * 2 / lens.side
  return { s, x: BALL.cx - REACH - lens.x * s, y: BALL.cy - REACH - lens.y * s }
}

// the closed scene, w wide, with the resonator at tx, the ball's middle, as far as the scale limit allows
export function scenePlace(p: BoardScene, w: number, tx: number): Place {
  const cover = Math.max(w / p.w, HEAD_H / p.h)
  const behind = Math.max(tx / (p.x * p.w), (w - tx) / ((1 - p.x) * p.w))
  return at(p, clamp(behind, cover, cover * 1.35), tx, BALL.cy, w, HEAD_H)
}

// the open scene over a head w wide and h tall
export const openPlace = (p: BoardScene, w: number, h: number): Place => at(p, Math.max(w / p.w, h / p.h), w / 2, h * .42, w, h)

export const between = (a: Place, b: Place, t: number): Place => ({ s: lerp(a.s, b.s, t), x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) })
export const placeCss = (p: Place) => `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px) scale(${p.s.toFixed(5)})`
