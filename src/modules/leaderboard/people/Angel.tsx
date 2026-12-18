/*
  Author: Runor Ewhro
  description: the parts of an angel's profile: theme variables, the mark beside the name, the turning light, the
               avatar glass and the namecard face. staff give the angel role, and its flag is on the profile and every
               row look.
*/

import { useCallback, useId, useState, type CSSProperties } from 'react'
import type { ImageFrame } from '@/domain/leaderboard/documents'
import { addGlass } from './angelGlass'
import { addGlint, addLight } from './angelGlint'
import logo from '@/assets/thewuwacalculator.svg?raw'

// the blade paths from the app's own mark
const BLADES = [...logo.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1])

const hexHsl = (hex: string): [number, number, number] | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1], 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min
  if (!d) return [0, 0, l * 100]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, s * 100, l * 100]
}

// the second accent when an angel sets none: the first with its hue rotated most of the way round (orange gives
// violet)
export function secondAccent(accent: string): string {
  const hsl = hexHsl(accent)
  if (!hsl) return accent
  const [h, s, l] = hsl
  return `hsl(${Math.round((h + 250) % 360)} ${Math.round(Math.max(s, 60))}% ${Math.round(Math.min(Math.max(l, 58), 72))}%)`
}

// an angel's theme as css variables: --t1 their accent (the app's without one), --t2 their second accent
export function angelVars(accent: string | null | undefined, accent2: string | null | undefined): CSSProperties {
  const t1 = accent ?? '#f5a742'
  return { '--t1': t1, '--t2': accent2 ?? secondAccent(t1) } as CSSProperties
}

// the mark beside an angel's name; `entry` also plays its highlight when it first shows (angelGlint.ts)
export function AngelMark({ className = '', entry = false }: { className?: string; entry?: boolean }) {
  const id = useId().replace(/:/g, '')
  const ref = useCallback((el: SVGSVGElement | null) => el ? addGlint(el, entry) : undefined, [entry])
  return (
    <svg ref={ref} className={`agm ${className}`} viewBox="0 0 490 372" role="img" aria-label="Angel">
      <defs>
        <linearGradient id={`${id}g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--t1)' }} /><stop offset="1" style={{ stopColor: 'var(--t2)' }} />
        </linearGradient>
        <linearGradient id={`${id}s`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset=".5" stopColor="#fff" stopOpacity=".85" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={`${id}c`}>{BLADES.map((d) => <path key={d} d={d} />)}</clipPath>
      </defs>
      {BLADES.map((d) => <path key={d} d={d} fill={`url(#${id}g)`} />)}
      <g clipPath={`url(#${id}c)`}><rect className="agm-sh" x="-200" y="0" width="160" height="372" fill={`url(#${id}s)`} /></g>
      {BLADES.map((d) => <path key={d} className="agm-edge" d={d} />)}
    </svg>
  )
}

// the turning light on an angel's surface, paused out of view; the host needs a radius and `position: relative`
export function AngelLight({ className = '' }: { className?: string }) {
  const [delay] = useState(() => `${(-Math.random() * 6).toFixed(2)}s`)
  const ring = <i className="agl-r"><b /></i>
  return <i ref={lightRef} className={`agl ${className}`} aria-hidden="true" style={{ '--dl': delay } as CSSProperties}>{ring}<i className="agl-g">{ring}</i></i>
}
const lightRef = (el: HTMLElement | null) => el ? addLight(el) : undefined

// the glass over an angel's avatar (angelGlass.ts), in its Framed frame; the plain avatar shows until it draws, and
// without WebGL 2
export function AngelGlass({ src, frame, banner }: { src: string; frame?: ImageFrame | null; banner?: string | null }) {
  const x = frame?.x, y = frame?.y, zoom = frame?.zoom
  const ref = useCallback((el: HTMLCanvasElement | null) => el
    ? addGlass(el, { src, env: banner ?? null, frame: x == null ? null : { x, y: y ?? 50, zoom: zoom ?? 1 } })
    : undefined, [src, banner, x, y, zoom])
  return <canvas className="agx" ref={ref} aria-hidden="true" />
}

// the pinback-button face of an angel's namecard, chip or card (.agb in pages/leaderboard/angel.css)
export const ButtonFace = () => <i className="agb-f" aria-hidden="true" />
