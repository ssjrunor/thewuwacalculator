/*
  Author: Runor Ewhro
  description: the submit sheet's step-by-step guide to finding a card link or file name in Discord.
*/

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

type Path = 'link' | 'file'
// [left, top, width, height] in the capture's pixels
type Box = readonly [number, number, number, number]

interface Shot {
  src: string
  w: number
  h: number
  box: Box
  // padding around the box, the largest scale of a capture, and whether it must fill the frame
  pad: number
  max: number
  fill: boolean
}

interface Step { shot: Shot; tick: string; say: ReactNode }

const at = (name: string) => `/assets/app/card-source/${name}.webp`
const shot = (name: string, w: number, h: number, box: Box, pad: number, max: number, fill: boolean): Shot =>
  ({ src: at(name), w, h, box, pad, max, fill })

const CREATE: Step = { shot: shot('create', 1056, 322, [45, 76, 938, 100], 1.13, 1.1, false), tick: '/create', say: <>type <code>/create</code> to wuwa bot in Discord</> }
const PICK: Step = { shot: shot('resonator', 900, 850, [145, 692, 720, 72], 1.6, 1.1, true), tick: 'resonator', say: 'choose the resonator' }
const OPEN: Step = { shot: shot('preview', 511, 323, [86, 21, 380, 232], 1.12, 1.2, false), tick: 'open card', say: 'click the card the bot sends, so it opens full size' }
const FULL: Step = { shot: shot('full', 1680, 927, [157, 80, 1366, 766], 1.1, 1.1, false), tick: 'right-click', say: 'right-click the full-size card, not the small preview' }

const PATHS: Record<Path, readonly Step[]> = {
  link: [CREATE, PICK, OPEN, FULL,
    { shot: shot('copy', 1598, 896, [26, 192, 546, 48], 1.6, 1.1, true), tick: 'copy address', say: <><code>Copy Image Address</code>, then paste it below</> }],
  file: [CREATE, PICK, OPEN, FULL,
    { shot: shot('save', 1364, 774, [17, 91, 273, 24], 1.6, 2, true), tick: 'save image', say: <>pick <code>Save Image As…</code>, then save the card</> },
    { shot: shot('name', 242, 268, [14, 128, 214, 92], 2.6, 1, false), tick: 'file name', say: 'drop the file below or paste its name. keep the name kuro gave it' }],
}
// each capture once, in first-shown order
const SHOTS = [...new Set([...PATHS.link, ...PATHS.file].map((s) => s.shot))]

// the capture's position, with its box centred at the largest allowed scale, and the ring's, in frame pixels
function aim(s: Shot, W: number, H: number) {
  const [bx, by, bw, bh] = s.box
  const fit = Math.min(s.max, W / (bw * s.pad), H / (bh * s.pad))
  const z = s.fill ? Math.max(fit, W / s.w, H / s.h) : fit
  // a capture larger than the frame is clamped to its edges, a smaller one is centred
  const place = (frame: number, size: number, start: number, span: number) => size * z >= frame
    ? Math.min(0, Math.max(frame - size * z, frame / 2 - (start + span / 2) * z))
    : (frame - size * z) / 2
  const x = place(W, s.w, bx, bw)
  const y = place(H, s.h, by, bh)
  const p = 4
  return { cam: `translate(${x}px, ${y}px) scale(${z})`, ring: { left: bx * z + x - p, top: by * z + y - p, width: bw * z + p * 2, height: bh * z + p * 2 } }
}

const calm = () => document.documentElement.classList.contains('reduce-animation')

export function CardSource({ field }: { field: RefObject<HTMLDivElement | null> }) {
  const [path, setPath] = useState<Path>('link')
  const [step, setStep] = useState(0)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const frame = useRef<HTMLDivElement>(null)
  const steps = PATHS[path]
  const n = Math.min(step, steps.length - 1)
  const now = steps[n]

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // the last step highlights the field it ends in
  const go = useCallback((to: number, p: Path = path) => {
    const last = PATHS[p].length - 1
    const next = Math.max(0, Math.min(last, to))
    setStep(next)
    if (next === last && next !== n && !calm()) {
      field.current?.animate([
        { boxShadow: 'inset 0 0 0 1px var(--hair-2)' },
        { boxShadow: 'inset 0 0 0 1px var(--accent), 0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent)', offset: .25 },
        { boxShadow: 'inset 0 0 0 1px var(--accent), 0 0 0 4px color-mix(in srgb, var(--accent) 18%, transparent)', offset: .7 },
        { boxShadow: 'inset 0 0 0 1px var(--hair-2)' },
      ], { duration: 1400, easing: 'cubic-bezier(.2, .8, .2, 1)' })
    }
  }, [field, n, path])

  const key = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return
    if (event.key === 'ArrowRight') { event.preventDefault(); go(n + 1) }
    if (event.key === 'ArrowLeft') { event.preventDefault(); go(n - 1) }
  }

  const aimed = size.w ? aim(now.shot, size.w, size.h) : null

  return (
    <div className="crl" onKeyDown={key}>
      <div ref={frame} className="crl-frame" aria-hidden="true">
        {/* render every capture, so each stays in place while the frame crossfades between steps */}
        {size.w ? SHOTS.map((s) => (
          <div key={s.src} className={`crl-cam${s === now.shot ? ' on' : ''}`} style={{ transform: aim(s, size.w, size.h).cam }}>
            <img src={s.src} width={s.w} height={s.h} alt="" draggable={false} />
          </div>
        )) : null}
        {aimed ? <span className="crl-ring" style={aimed.ring as CSSProperties} /> : null}
      </div>
      <p className="crl-say" aria-live="polite"><i>{n + 1}</i>{now.say}</p>
      <div className="crl-bar">
        <button type="button" className="crl-nav" aria-label="Previous step" disabled={n === 0} onClick={() => go(n - 1)}><ChevronLeft aria-hidden="true" /></button>
        {steps.map((s, i) => (
          <button key={s.tick} type="button" className={`crl-tick${i === n ? ' on' : i < n ? ' done' : ''}`}
            aria-label={`step ${i + 1}, ${s.tick}`} aria-current={i === n ? 'step' : undefined} onClick={() => go(i)}>
            <span>{i + 1}{i === n ? ` ${s.tick}` : ''}</span>
          </button>
        ))}
        <button type="button" className="crl-nav" aria-label="Next step" disabled={n === steps.length - 1} onClick={() => go(n + 1)}><ChevronRight aria-hidden="true" /></button>
        <span className="crl-fork" role="group" aria-label="What to submit">
          {(['link', 'file'] as const).map((p) => (
            <button key={p} type="button" aria-pressed={path === p} onClick={() => { setPath(p); go(n, p) }}>{p}</button>
          ))}
        </span>
      </div>
    </div>
  )
}
