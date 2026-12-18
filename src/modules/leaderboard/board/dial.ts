/*
  Author: Runor Ewhro
  description: the board dial's two geometries, in the head's own pixels: the ring around the board's face, and the
               ball for a board with a picture.
*/

import type { Listed } from '../core/rows'

// the stats radar: its middle, its spokes' start and end, and its labels' position
export interface RadarShape { cx: number; cy: number; radar: { from: number; to: number; label: number } }

interface DialShape extends RadarShape {
  // the start radius of the score lines, and the length of the top one past its 8px base
  r0: number
  L: number
}

export const RING: DialShape = { cx: 584, cy: 252, r0: 126, L: 58, radar: { from: 126, to: 190, label: 208 } }
// the ball, and its radar's units as mapped onto its surface (BALL_WRAP)
export const BALL: RadarShape & { r: number } = { cx: 584, cy: 248, r: 158, radar: { from: 30, to: 138, label: 174 } }
// the angle of the radar's spokes around the ball, in radians from its middle
export const BALL_WRAP = 1.291
// the most score lines that fit on the ball's ring
export const BALL_LINES = 140
// the head's height with the picture closed
export const HEAD_H = 496

// one score line: v is 0 for the board's lowest score and 1 for its top
export interface Tick { v: number; cls: string; row: Listed | null; rank: number; score: number }
