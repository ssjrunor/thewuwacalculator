/*
  Author: Runor Ewhro
  description: math for the leaderboard's manual animations: clamping, mixing, easing and one spring step.
*/

export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const eio = (t: number) => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
export const eout = (t: number) => 1 - (1 - t) ** 3

// the hover layers' spring: stiff, near critically damped
const SPRING = { k: 300, d: 30 }

// one step of a spring toward `to`, over dt seconds; returns the new position and velocity
export function springStep(at: number, v: number, to: number, dt: number): [number, number] {
  const next = v + (SPRING.k * (to - at) - SPRING.d * v) * dt
  return [at + next * dt, next]
}

// a frame's time step in seconds, capped so a stalled frame does not destabilize the spring
export const frameDt = (now: number, last: number) => Math.min(.032, (now - last) / 1000)
