/*
  Author: Runor Ewhro
  description: the in-place profile editing controls: picture framing, the name and signature fields, links and the
               accent colour line.
*/

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ExternalLink, Plus, X } from 'lucide-react'
import type { ImageFrame } from '@/domain/leaderboard/documents'
import { ATTR_COLORS } from '@/domain/gameData/attributeDisplay'
import { MAX } from '../../state/profileDraft'

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places
export const ZOOM = { min: 1, max: 4 }
const tidy = (f: ImageFrame): ImageFrame => ({ x: round(clamp(f.x, 0, 100), 1), y: round(clamp(f.y, 0, 100), 1), zoom: round(clamp(f.zoom, ZOOM.min, ZOOM.max), 2) })

// pictures

// the frame's own default point for an unframed picture (its --fx and --fy), so the first drag starts where it sits
function pointOf(el: HTMLElement): ImageFrame {
  const css = getComputedStyle(el), num = (name: string) => parseFloat(css.getPropertyValue(name))
  return { x: Number.isFinite(num('--fx')) ? num('--fx') : 50, y: Number.isFinite(num('--fy')) ? num('--fy') : 50, zoom: 1 }
}

// where the whole picture lies on screen for a frame: covering the box at the point, then scaled about it
function lie(el: HTMLElement, img: HTMLImageElement, f: ImageFrame) {
  const r = el.getBoundingClientRect(), W = r.width, H = r.height
  const s0 = Math.max(W / img.naturalWidth, H / img.naturalHeight), w = img.naturalWidth * s0, h = img.naturalHeight * s0
  const fx = f.x / 100, fy = f.y / 100, ox = W * fx, oy = H * fy
  return { r, left: r.left + ox + f.zoom * ((W - w) * fx - ox), top: r.top + oy + f.zoom * ((H - h) * fy - oy), width: w * f.zoom, height: h * f.zoom }
}

// one faint copy of the whole picture, laid where it lies while its frame moves
let spillEl: HTMLImageElement | null = null
let spillTimer = 0
function spill(el: HTMLElement | null, f: ImageFrame | null, round: boolean, linger = 0) {
  window.clearTimeout(spillTimer)
  const img = el?.querySelector('img')
  if (!el || !f || !img?.naturalWidth) {
    if (spillEl) spillTimer = window.setTimeout(() => spillEl?.classList.remove('on'), linger)
    return
  }
  if (!spillEl) { spillEl = document.createElement('img'); spillEl.className = 'pfe-spill'; spillEl.alt = ''; spillEl.setAttribute('aria-hidden', 'true'); document.body.append(spillEl) }
  const g = lie(el, img, f)
  if (spillEl.src !== img.currentSrc) spillEl.src = img.currentSrc
  Object.assign(spillEl.style, { left: `${g.left}px`, top: `${g.top}px`, width: `${g.width}px`, height: `${g.height}px` })
  // the frame's edges in the picture's own box: the copy fades out from them
  for (const [k, v] of [['--ft', g.r.top - g.top], ['--fb', g.r.bottom - g.top], ['--fl', g.r.left - g.left], ['--fr', g.r.right - g.left]] as const) spillEl.style.setProperty(k, `${v}px`)
  spillEl.classList.toggle('round', round)
  spillEl.classList.add('on')
  if (linger) spillTimer = window.setTimeout(() => spillEl?.classList.remove('on'), linger)
}

// drags a picture inside its frame from a handle (the frame or a surface around it), zooms it on the wheel, resets it
// on a double click; `skip` names what inside the handle keeps its own pointer
export function useFrameDrag({ on, frame, frameEl, onChange, round: isRound = false, skip, wheel = false }: {
  on: boolean
  frame: ImageFrame | null
  frameEl: () => HTMLElement | null
  onChange: (frame: ImageFrame | null) => void
  round?: boolean
  skip?: string
  wheel?: boolean
}) {
  const [handle, setHandle] = useState<HTMLElement | null>(null)
  const [moving, setMoving] = useState(false)
  // the listeners are added once per handle and read the latest frame and setter here
  const live = useRef({ frame, frameEl, onChange, isRound, skip })
  useEffect(() => { live.current = { frame, frameEl, onChange, isRound, skip } })

  useEffect(() => {
    if (!on || !handle) return
    let drag: { x: number; y: number; f: ImageFrame; over: { x: number; y: number }; id: number } | null = null
    const at = () => { const el = live.current.frameEl(); return el ? live.current.frame ?? pointOf(el) : null }
    const skipped = (event: Event) => Boolean(live.current.skip && (event.target as Element | null)?.closest(live.current.skip))
    const set = (f: ImageFrame | null, linger = 0) => { live.current.onChange(f); spill(live.current.frameEl(), f, live.current.isRound, linger) }
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || skipped(event)) return
      const el = live.current.frameEl(), img = el?.querySelector('img'), f = at()
      if (!el || !img?.naturalWidth || !f) return
      // how far the picture, covering the frame at its zoom, overhangs it: a drag that long moves the point from one
      // edge of the picture to the other
      const { width: w, height: h } = el.getBoundingClientRect()
      const s = Math.max(w / img.naturalWidth, h / img.naturalHeight) * f.zoom
      event.preventDefault()
      handle.setPointerCapture(event.pointerId)
      drag = { x: event.clientX, y: event.clientY, f, over: { x: img.naturalWidth * s - w, y: img.naturalHeight * s - h }, id: event.pointerId }
      setMoving(true)
      spill(el, f, live.current.isRound)
    }
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return
      // the picture follows the pointer: dragging it right brings its left side into view, a smaller x
      const dx = drag.over.x > .5 ? (event.clientX - drag.x) / drag.over.x * 100 : 0
      const dy = drag.over.y > .5 ? (event.clientY - drag.y) / drag.over.y * 100 : 0
      set(tidy({ ...drag.f, x: drag.f.x - dx, y: drag.f.y - dy }))
    }
    const up = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.id) return
      drag = null
      setMoving(false)
      spill(null, null, false)
    }
    const reset = (event: MouseEvent) => { if (!skipped(event)) set(null, 500) }
    const zoom = (event: WheelEvent) => {
      if (skipped(event)) return
      const f = at()
      if (!f) return
      event.preventDefault()
      set(tidy({ ...f, zoom: f.zoom * Math.exp(-event.deltaY * 0.0015) }), 700)
    }
    handle.addEventListener('pointerdown', down)
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
    handle.addEventListener('dblclick', reset)
    if (wheel) handle.addEventListener('wheel', zoom, { passive: false })
    return () => {
      handle.removeEventListener('pointerdown', down)
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      handle.removeEventListener('dblclick', reset)
      handle.removeEventListener('wheel', zoom)
      spill(null, null, false)
    }
  }, [on, handle, wheel])

  return { ref: setHandle, moving }
}

// the arrow keys move a picture, + and - zoom it, 0 resets it, as the pointer does
export function frameKeys(frame: ImageFrame | null, fallback: () => ImageFrame | null, onChange: (frame: ImageFrame | null) => void) {
  return (event: KeyboardEvent) => {
    const f = frame ?? fallback()
    if (!f) return
    const step = event.shiftKey ? 5 : 1
    const next = event.key === 'ArrowLeft' ? { ...f, x: f.x + step } : event.key === 'ArrowRight' ? { ...f, x: f.x - step }
      : event.key === 'ArrowUp' ? { ...f, y: f.y + step } : event.key === 'ArrowDown' ? { ...f, y: f.y - step }
      : event.key === '+' || event.key === '=' ? { ...f, zoom: f.zoom + .1 } : event.key === '-' ? { ...f, zoom: f.zoom - .1 }
      : event.key === '0' ? null : undefined
    if (next === undefined) return
    event.preventDefault()
    onChange(next && tidy(next))
  }
}

// the zoom line of a picture in the banner's bar
export function ZoomLine({ frame, label, fallback, onChange, disabled }: {
  frame: ImageFrame | null
  label: string
  fallback: () => ImageFrame | null
  onChange: (frame: ImageFrame | null) => void
  disabled?: boolean
}) {
  const z = frame?.zoom ?? 1
  return (
    <label className="pfe-zoom">
      <input type="range" min={ZOOM.min} max={ZOOM.max} step={0.01} value={z} disabled={disabled} aria-label={`${label} zoom`}
        style={{ '--v': `${(z - ZOOM.min) / (ZOOM.max - ZOOM.min) * 100}%` } as CSSProperties}
        onChange={(event) => { const f = frame ?? fallback(); if (f) onChange(tidy({ ...f, zoom: Number(event.target.value) })) }} />
      <output>{z.toFixed(2)}x</output>
    </label>
  )
}

// words

// text typed over its own rendering: the real element shows the words as they will read (an angel's name has its
// ink), and a clear field over it takes the typing. enter ends a one-line field
export function TypeOver({ value, onChange, label, max, multiline, render }: {
  value: string
  onChange: (value: string) => void
  label: string
  max?: number
  multiline?: boolean
  // the real element, given the words to show
  render: (shown: string) => ReactNode
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  // a trailing line break shows as a line in the field but not in the element under it
  const shown = multiline && value.endsWith('\n') ? `${value}\u200b` : value
  return (
    <span className={`pfe-type${multiline ? ' ml' : ''}`}>
      {render(shown)}
      <textarea ref={field} value={value} rows={1} maxLength={max} spellCheck={false} aria-label={label}
        onChange={(event) => onChange(multiline ? event.target.value : event.target.value.replace(/\n/g, ''))}
        onKeyDown={(event) => { if (!multiline && event.key === 'Enter') { event.preventDefault(); field.current?.blur() } }} />
    </span>
  )
}

// a field as wide as its words
function Grow({ value, onChange, placeholder, label, max, autoFocus, className = '' }: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  max?: number
  autoFocus?: boolean
  className?: string
}) {
  return (
    <span className={`pfe-grow ${className}`} data-v={value || placeholder}>
      <input value={value} placeholder={placeholder} maxLength={max} aria-label={label} size={1} spellCheck={false} autoFocus={autoFocus}
        onChange={(event) => onChange(event.target.value)} />
    </span>
  )
}

// the links where they show: each label typed in place, its address under it while it has focus
export function LinksEdit({ links, onChange }: { links: Array<{ label: string; url: string }>; onChange: (links: Array<{ label: string; url: string }>) => void }) {
  const [fresh, setFresh] = useState(-1)
  const at = (i: number, patch: Partial<{ label: string; url: string }>) => onChange(links.map((l, j) => j === i ? { ...l, ...patch } : l))
  return (
    <div className="pfb-links pfe-links">
      {links.map((l, i) => (
        <span key={i} className={`pfe-l${l.url.trim() ? '' : ' bare'}`}>
          <ExternalLink className="lu" aria-hidden="true" />
          <Grow value={l.label} placeholder="label" label="Link label" max={MAX.label} autoFocus={i === fresh} onChange={(label) => at(i, { label })} />
          <span className="pfe-url">
            <Grow value={l.url} placeholder="https://" label="Link address" onChange={(url) => at(i, { url })} />
            <button type="button" aria-label="Remove link" onClick={() => onChange(links.filter((_, j) => j !== i))}><X aria-hidden="true" /></button>
          </span>
        </span>
      ))}
      {links.length < MAX.links ? <button type="button" className="pfe-add" onClick={() => { setFresh(links.length); onChange([...links, { label: '', url: '' }]) }}>
        <Plus aria-hidden="true" />link</button> : null}
    </div>
  )
}

// colour

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min
  if (!d) return [0, 0, l * 100]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s * 100, l * 100]
}

function hslToHex(h: number, s: number, l: number): string {
  const a = s / 100 * Math.min(l / 100, 1 - l / 100)
  const f = (n: number) => { const k = (n + h / 30) % 12; return Math.round((l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255) }
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

// accent lightness range: accents ring avatars and colour text on both themes, so they stay away from black and white
const LIGHT = { lo: 38, hi: 76 }
const readable = (hex: string) => { const [h, s, l] = hexToHsl(hex); return hslToHex(h, s, clamp(l, LIGHT.lo, LIGHT.hi)) }
const PRESETS = Object.entries(ATTR_COLORS).map(([name, c]) => [name, c.toLowerCase()] as const)
  .filter(([, c], i, all) => all.findIndex(([, d]) => d === c) === i)
const SPECTRUM = Array.from({ length: 13 }, (_, i) => `hsl(${i * 30} 85% 60%) ${(i / 12 * 100).toFixed(2)}%`).join(', ')
// a colour's place on the line: its hue, or the far end for a grey
const placeOf = (hex: string) => { const [h, s] = hexToHsl(hex); return s < 8 ? 1 : h / 360 }
// a css colour (the derived second accent is hsl) as hex, read once through a canvas
const asHex = (color: string) => {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase()
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return '#888888'
  ctx.fillStyle = color
  return ctx.fillStyle
}

export interface Bead {
  key: string
  label: string
  value: string | null
  // the colour it shows while unset (the theme's accent, or one turned from the first)
  unset: string
  // what unsetting it means, for its title
  none: string
}

// the colour line: one track of hues, a bead per accent. drag a bead along for its hue and across for its lightness,
// click the line to move the chosen bead there, or a marked attribute colour to take it; double-click a bead to unset
// it
export function HueLine({ beads, onChange }: { beads: Bead[]; onChange: (key: string, hex: string | null) => void }) {
  const [active, setActive] = useState(beads[0]?.key ?? '')
  const [dragging, setDragging] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<{ key: string; y: number; s: number; l: number } | null>(null)
  const cur = beads.find((b) => b.key === active) ?? beads[0]
  const shownValue = cur?.value ?? null
  const [hexText, setHexText] = useState(shownValue ?? '')
  // a new value from outside (a drag, a preset, unsetting) or another bead refills the field
  const [seen, setSeen] = useState(`${active}:${shownValue}`)
  if (seen !== `${active}:${shownValue}`) { setSeen(`${active}:${shownValue}`); setHexText(shownValue ?? '') }

  const along = (x: number) => { const r = rail.current?.getBoundingClientRect(); return r ? clamp((x - r.left) / r.width, 0, 1) : 0 }
  const tone = (b: Bead) => { const c = asHex(b.value ?? b.unset); const [, s, l] = hexToHsl(c); return { s: s < 8 ? 70 : Math.max(s, 45), l: clamp(l, LIGHT.lo, LIGHT.hi) } }
  const commit = () => {
    const raw = hexText.trim().replace(/^#?/, '#').toLowerCase()
    if (/^#[0-9a-f]{6}$/.test(raw)) onChange(active, readable(raw))
    else setHexText(shownValue ?? '')
  }
  const marks = beads.map((b) => ({ ...b, c: asHex(b.value ?? b.unset), p: placeOf(asHex(b.value ?? b.unset)) }))
  const [lo, hi] = marks.length > 1 ? [Math.min(marks[0].p, marks[1].p), Math.max(marks[0].p, marks[1].p)] : [0, 0]
  const [c1, c2] = marks.length > 1 ? marks[0].p <= marks[1].p ? [marks[0].c, marks[1].c] : [marks[1].c, marks[0].c] : ['', '']

  return (
    <div className={`pfe-hue${dragging ? ' drag' : ''}`} style={{ '--spec': `linear-gradient(90deg, ${SPECTRUM})` } as CSSProperties}>
      <div ref={rail} className="pfe-hue-rail"
        onPointerDown={(event) => {
          if ((event.target as Element).closest('.pfe-bead, .pfe-pre')) return
          const b = beads.find((x) => x.key === active)
          if (!b) return
          const { s, l } = tone(b)
          onChange(active, hslToHex(along(event.clientX) * 359.9, s, l))
        }}>
        <i className="pfe-hue-tr" />
        {marks.length > 1 ? <i className="pfe-hue-seg" style={{ '--a': lo, '--b': hi, '--c1': c1, '--c2': c2 } as CSSProperties} /> : null}
        {PRESETS.map(([name, c]) => (
          <button key={c} type="button" className="pfe-pre" title={name} aria-label={`${name} colour`}
            style={{ '--c': c, '--at': placeOf(c) } as CSSProperties} onClick={() => onChange(active, c)} />
        ))}
        {marks.map((b) => (
          <button key={b.key} type="button" className={`pfe-bead${b.key === active ? ' on' : ''}${b.value ? '' : ' unset'}`} data-hex={b.c}
            aria-label={`${b.label}: ${b.value ?? b.none}. drag along for the hue, across for the lightness, double-click for ${b.none.toLowerCase()}`}
            title={`${b.label}, double-click for ${b.none.toLowerCase()}`}
            style={{ '--c': b.c, '--p': b.p } as CSSProperties}
            onPointerDown={(event) => {
              setActive(b.key)
              const { s, l } = tone(b)
              drag.current = { key: b.key, y: event.clientY, s, l }
              event.currentTarget.setPointerCapture(event.pointerId)
              event.preventDefault()
              setDragging(true)
            }}
            onPointerMove={(event) => {
              const d = drag.current
              if (!d) return
              onChange(d.key, hslToHex(along(event.clientX) * 359.9, d.s, clamp(d.l - (event.clientY - d.y) * .35, LIGHT.lo, LIGHT.hi)))
            }}
            onPointerUp={() => { drag.current = null; setDragging(false) }}
            onPointerCancel={() => { drag.current = null; setDragging(false) }}
            onDoubleClick={() => onChange(b.key, null)}
            onKeyDown={(event) => {
              const step = event.key === 'ArrowRight' ? 3 : event.key === 'ArrowLeft' ? -3 : 0
              if (!step) return
              event.preventDefault()
              const [h] = hexToHsl(b.c), { s, l } = tone(b)
              onChange(b.key, hslToHex((h + step + 360) % 360, s, l))
            }}
            onFocus={() => setActive(b.key)} />
        ))}
      </div>
      <label className="pfe-hex">
        <i style={{ background: cur ? asHex(cur.value ?? cur.unset) : undefined }} />
        <input value={hexText} placeholder={cur?.value ? '' : 'auto'} spellCheck={false} maxLength={7} aria-label={`${cur?.label ?? 'Accent'} hex`}
          onChange={(event) => setHexText(event.target.value)} onBlur={commit}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit() } }} />
      </label>
    </div>
  )
}
