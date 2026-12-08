/*
  Author: Runor Ewhro
  description: the board dial's two shapes, in the head's own pixels: the ring around the board's face, and the glass
               ball a board with a picture has.
*/

import type { Listed } from '../../model/listed'

// the stats radar: its middle, where its spokes start and end, and where their labels stand
export interface RadarShape { cx: number; cy: number; radar: { from: number; to: number; label: number } }

export interface DialShape extends RadarShape {
  // where the score lines start, and how long the top one is past its 8px foot
  r0: number
  L: number
}

export const RING: DialShape = { cx: 584, cy: 252, r0: 126, L: 58, radar: { from: 126, to: 190, label: 208 } }
// the ball, and its radar's own units, which the ball's surface wraps (BALL_WRAP)
export const BALL: RadarShape & { r: number } = { cx: 584, cy: 248, r: 158, radar: { from: 30, to: 138, label: 174 } }
// how far round the ball, in radians from its middle, the radar's spokes reach
export const BALL_WRAP = 1.291
// the most score lines that stand apart on the ball's ring
export const BALL_LINES = 140
// the head's height with the picture closed
export const HEAD_H = 496

// one score line: v is 0 for the board's lowest score and 1 for its top
export interface Tick { v: number; cls: string; row: Listed | null; rank: number; score: number }
