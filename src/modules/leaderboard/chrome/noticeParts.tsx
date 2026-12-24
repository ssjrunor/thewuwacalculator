/*
  Author: Runor Ewhro
  description: the parts the service notices share: the tone disc, the countdown whose digits roll, the track of a
               notice's hours with a thumb at now, and the spring that animates a notice's change of shape in place.
*/

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Clock3, Gauge, Lock, Pause, TriangleAlert } from 'lucide-react'
import { hm } from '../core/text'
import type { NoticeGlyph } from './serviceText'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const GLYPHS = { clock: Clock3, gauge: Gauge, check: Check, pause: Pause, lock: Lock, alert: TriangleAlert }

export const motionOn = () => !document.documentElement.classList.contains('reduce-animation')

// a damped spring sampled into a linear() easing, with the time it takes to settle
function spring(stiffness: number, damping: number): KeyframeAnimationOptions {
  let x = 0, v = 0, t = 0, i = 0
  const dt = 1 / 240, points = [0]
  while (t < 1.6) {
    v += (stiffness * (1 - x) - damping * v) * dt
    x += v * dt
    t += dt
    if (++i % 4 === 0) points.push(Number(x.toFixed(4)))
    if (t > 0.25 && Math.abs(1 - x) < 0.001 && Math.abs(v) < 0.02) break
  }
  points.push(1)
  return { easing: `linear(${points.join(',')})`, duration: Math.round(t * 1000) }
}
// a small overshoot for sizes, and none for values that must stay within their end
export const SPRING = spring(300, 26)
export const SETTLE = spring(320, 36)

// the share of the last hour before a start that has passed, for the disc's ring
export const lastHour = (to: number, now: number) => Math.max(0.02, Math.min(1, 1 - (to - now) / HOUR))

export function Disc({ glyph, small, ring }: { glyph: NoticeGlyph; small?: boolean; ring?: number | null }) {
  const Icon = GLYPHS[glyph]
  return (
    <span className={`sgl-dc${small ? ' sm' : ''}`} aria-hidden="true">
      <Icon />
      {ring != null ? (
        <svg className="sgl-arc" viewBox="0 0 40 40">
          <circle className="t" cx="20" cy="20" r="19" />
          <circle className="p" cx="20" cy="20" r="19" pathLength={100} strokeDasharray={`${(ring * 100).toFixed(1)} 100`} />
        </svg>
      ) : null}
    </span>
  )
}

// the clock, read again every quarter second while a countdown runs
export function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [running])
  return now
}

// mm:ss inside the hour, 4h 29m before it
export function Countdown({ to, now }: { to: number; now: number }) {
  const left = Math.max(0, to - now)
  const box = useRef<HTMLSpanElement>(null)
  const seconds = Math.ceil(left / 1000)
  const text = left >= HOUR ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  const was = useRef(text)
  // animate each changed digit into place
  useLayoutEffect(() => {
    const before = was.current
    was.current = text
    if (!text || !before || before.length !== text.length || !box.current || !motionOn()) return
    ;[...text].forEach((digit, i) => {
      if (digit === before[i]) return
      box.current?.children[i]?.animate([{ transform: 'translateY(-.42em)', opacity: 0, filter: 'blur(1.5px)' }, { transform: 'none', opacity: 1, filter: 'blur(0)' }],
        { duration: 300, easing: 'cubic-bezier(.2,.9,.25,1)' })
    })
  }, [text])
  if (!text) {
    const minutes = Math.floor(left / MINUTE)
    return <span className="sgl-cnt"><small>in</small>{Math.floor(minutes / 60)}<small>h</small>{String(minutes % 60).padStart(2, '0')}<small>m</small></span>
  }
  return <span ref={box} className="sgl-cnt" aria-label={`${Math.floor(seconds / 60)} minutes ${seconds % 60} seconds`}>{[...text].map((digit, i) => <span key={i}>{digit}</span>)}</span>
}

// a notice's hours on a line: the window in its tone, and a thumb at now; a window hours away is drawn past a break
export function Track({ span, now }: { span: { from: number; to: number | null; kind: 'plan' | 'running' | 'over' }; now: number }) {
  const parts: React.ReactNode[] = []
  const line = (key: string, from: number, to: number, className = 'ln') => <i key={key} className={className} style={{ left: `${from}%`, width: `${Math.max(0, to - from)}%` }} />
  const label = (key: string, at: number, text: string, className = '') => <span key={key} className={`lb ${className}`} style={{ left: `${at}%` }}>{text}</span>
  if (span.kind === 'plan' && span.from - now > 3 * HOUR) {
    const to = span.to ?? span.from + HOUR
    const a = span.from - 40 * MINUTE, b = to + 40 * MINUTE, x = (t: number) => 27 + (t - a) / (b - a) * 72
    parts.push(line('l0', 0, 17), line('l1', 25, 100), label('gap', 21, `${Math.round((span.from - now) / HOUR)}h`, 'gap'),
      line('w', x(span.from), x(to), 'wn'), <i key="th" className="th" style={{ left: '6%' }} />, label('now', 6, 'now', 'now'),
      label('s', x(span.from), hm(span.from)), span.to ? label('e', x(span.to), hm(span.to)) : null)
    return <div className="sgl-trk" aria-hidden="true">{parts}</div>
  }
  const end = span.to ?? now
  const a = Math.min(now, span.from) - 16 * MINUTE, b = Math.max(now, end) + 16 * MINUTE, x = (t: number) => 1 + (t - a) / (b - a) * 98
  parts.push(line('l', 0, 100))
  if (span.kind === 'plan') parts.push(line('w', x(span.from), x(end), 'wn'), label('s', x(span.from), hm(span.from)), span.to ? label('e', x(span.to), hm(span.to)) : null)
  if (span.kind === 'running') parts.push(line('w', x(span.from), x(now), 'wn open'), label('s', x(span.from), hm(span.from)))
  if (span.kind === 'over') parts.push(line('w', x(span.from), x(end), 'wn past'), label('s', x(span.from), hm(span.from)), label('e', x(end), hm(end)))
  parts.push(<i key="th" className="th" style={{ left: `${x(now)}%` }} />)
  if (span.kind !== 'over') parts.push(label('now', x(now), 'now', 'now'))
  return <div className="sgl-trk" aria-hidden="true">{parts}</div>
}

// animates the element in `ref` from its last height to its new one whenever `shape` changes, and fades in the
// elements `fade` selects. a ResizeObserver records the last height, so the animation also starts from a height the
// element reached without a shape change (a notice opened inside it)
export function useShapeMorph(ref: RefObject<HTMLElement | null>, shape: string, fade = ':scope > *') {
  const seen = useRef<{ shape: string; height: number; el: HTMLElement | null }>({ shape, height: 0, el: null })
  const watch = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const before = seen.current
    if (el !== before.el) {
      watch.current?.disconnect()
      watch.current = el ? new ResizeObserver(() => { if (seen.current.el === el) seen.current.height = el.offsetHeight }) : null
      if (el) watch.current?.observe(el)
    }
    const height = el?.offsetHeight ?? 0
    seen.current = { shape, height, el }
    if (!el || !before.el || before.shape === shape || before.height <= 0 || Math.abs(before.height - height) < 1 || !motionOn()) return
    el.style.overflow = 'clip'
    el.animate([{ height: `${before.height}px` }, { height: `${height}px` }], SPRING).finished
      .catch(() => undefined).finally(() => { el.style.overflow = '' })
    for (const child of el.querySelectorAll(fade)) {
      child.animate([{ opacity: 0, transform: 'translateY(.35rem)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, delay: 90, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' })
    }
  })
  useEffect(() => () => watch.current?.disconnect(), [])
}
