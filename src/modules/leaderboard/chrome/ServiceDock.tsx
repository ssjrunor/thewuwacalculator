/*
  Author: Runor Ewhro
  description: the service's notices at the bottom of the leaderboard, in one panel with the submit bar: a notice that
               stops nothing is a platter above the bar that opens to show its hours, and while submissions are paused
               the Dock replaces the bar. also the header's status word.
*/

import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { ChevronUp, X } from 'lucide-react'
import { type ServiceView, useService } from '@/application/server/status'
import { hm } from '../core/text'
import { Countdown, Disc, lastHour, motionOn, SPRING, Track, useClock, useShapeMorph } from './noticeParts'
import { dockOf, type PlatterText, serviceWord } from './serviceText'

const HOUR = 3_600_000

export function ServiceDock({ view, now, shapeRef }: { view: ServiceView; now: number; shapeRef?: RefObject<HTMLDivElement | null> }) {
  const dock = dockOf(view, now)
  return (
    <div ref={shapeRef} className={`sgl sgl-dock t-${dock.tone}`} role="status">
      <Disc glyph={dock.glyph} ring={dock.done} />
      <span className="sgl-tt"><b>{dock.title}</b><small>{dock.text}</small></span>
      {dock.end ? <span className="sgl-end"><small>{dock.end[0]}</small><span className="sgl-cnt">{dock.end[1]}</span></span> : <span />}
    </div>
  )
}

// a notice that leaves submitting open: one line over the bar, and its hours above it when opened
export function ServicePlatter({ text, onDismiss, shapeRef, children }: {
  text: PlatterText
  onDismiss: () => void
  shapeRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const counting = text.countTo != null
  const now = useClock(open || counting)
  const closing = useRef<Animation | null>(null)
  useShapeMorph(shapeRef, open ? 'open' : 'shut', '.sgl-more')
  // on close, the shrunk height stays until the closed platter is drawn
  useLayoutEffect(() => { if (!open) { closing.current?.cancel(); closing.current = null } }, [open])

  const toggle = () => {
    const el = shapeRef.current
    if (!open || !el || !motionOn()) { setOpen(!open); return }
    const from = el.offsetHeight
    el.classList.remove('is-open')
    const to = el.offsetHeight
    el.classList.add('is-open')
    el.querySelector('.sgl-more')?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' })
    el.style.overflow = 'clip'
    closing.current = el.animate([{ height: `${from}px` }, { height: `${to}px` }], { ...SPRING, fill: 'forwards' })
    void closing.current.finished.then(() => { el.style.overflow = ''; setOpen(false) }, () => undefined)
  }

  const back = text.glyph === 'check'
  const soon = counting && text.countTo! - now < HOUR
  return (
    <div ref={shapeRef} className={`sgl sgl-plat t-${text.tone}${open ? ' is-open' : ''}`}>
      <div className="sgl-more" id="sgl-more">
        <p className="sgl-say">{text.sub}</p>
        <Track span={text.span} now={now} />
        {text.update ? <p className="sgl-upd"><time>{hm(text.update.at)}</time>{text.update.message}</p> : null}
        {back ? null : <div className="sgl-foot"><button type="button" className="sgl-hide" onClick={onDismiss}>hide</button></div>}
      </div>
      <div className="sgl-row">
        <button type="button" className="sgl-open" aria-expanded={open} aria-controls="sgl-more" onClick={toggle}>
          <Disc glyph={text.glyph} small ring={soon ? lastHour(text.countTo!, now) : null} />
          <span className="sgl-tt"><b>{text.title}</b></span>
          {counting ? <Countdown to={text.countTo!} now={now} /> : null}
        </button>
        {back
          ? <button type="button" className="sgl-gb" aria-label="Dismiss" title="Dismiss" onClick={onDismiss}><X aria-hidden="true" /></button>
          : <button type="button" className="sgl-gb chev" tabIndex={-1} aria-hidden="true" onClick={toggle}><ChevronUp /></button>}
      </div>
      {children}
    </div>
  )
}

// the header's word while the service is not fully open, or null
export function useServiceWord(): { label: string; hot: boolean } | null {
  return serviceWord(useService())
}
