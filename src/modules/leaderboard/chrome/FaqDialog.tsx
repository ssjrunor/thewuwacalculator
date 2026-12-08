/*
  Author: Runor Ewhro
  description: the leaderboard questions dialogue, opened from beside the submit bar or with the ? key. on the first
               visit it opens by itself and stays open until every answer is read.
*/

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import { ChevronDown, CircleHelp, X } from 'lucide-react'
import { isLbFaqRead, markLbFaqRead } from '@/application/persistence/lbFaq'
import { FAQ, askedHere, faqLines, faqOrder } from '../model/faq'
import { viewOf } from '../model/view'
import { askHeld, closeAsk, holdAsk, leaveAsk, openAsk, releaseAsk, useLbChrome } from './chrome'

// answers read this visit (dimmed in the list; a held read is done when it contains all of them)
const read = new Set<number>()
// the bar's stretch back, before the dialogue leaves the page
const SHRINK_MS = 600
// the stretch, before dev's first line
const STRETCH_MS = 380
// typing pace: quick when asked for, reading pace when held
const TYPE_MS = 8
const HELD_TYPE_MS = 22
// a held answer's full text unlocks after this much visible time per character
const FULL_MS = 12
const FULL_MIN_MS = 4000

const OPEN = 'what\'s up?'
const HELD_OPEN = 'hello there. before you look around, read all of these. you can leave once you have ദ്ദി(ᵔᗜᵔ)'
const AGAIN = 'anything else?'
const FREE = 'that\'s all of them. you\'re free to go. but... if you happened to ignore all this even after all the effort i put into making you read this AND chose to ask me this again on discord, i\'ll unfortunately ignore you ৻(  •̀ ᗜ •́  ৻)'
const toGo = (left: number) => (left === 1 ? 'one more to go.' : `${left} more to go.`)

const calm = () => document.documentElement.classList.contains('reduce-animation')
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

// the resonance ripple: a source and two arcs that pulse while dev is talking
function Ripple() {
  return (
    <svg className="lfq-rip" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="6.5" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M11.5 7.5a6.4 6.4 0 0 1 0 9" />
      <path d="M15.5 4.5a10.6 10.6 0 0 1 0 15" />
    </svg>
  )
}

interface Line { text: string; beat: number }

// visible time spent with `on` since `key` changed: it pauses while `on` is off and resumes where it stopped. frame
// deltas are clamped, so a hidden tab does not count
function useVisibleTime(key: number, on: boolean) {
  const [time, setTime] = useState({ key: -1, ms: 0 })
  useEffect(() => {
    if (!on) return
    let last = performance.now()
    let frame = 0
    const step = (now: number) => {
      const delta = Math.min(now - last, 100)
      last = now
      setTime((t) => ({ key, ms: (t.key === key ? t.ms : 0) + delta }))
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [key, on])
  return time.key === key ? time.ms : 0
}

// types a line in at `pace` ms a character, counting visible time only. the untyped rest is laid out but clear,
// so the box knows its height first
function useTyped(line: Line, pace: number) {
  const [typed, setTyped] = useState({ beat: -1, n: 0 })
  useEffect(() => {
    if (!line.text) return
    let spent = 0
    let last = performance.now()
    let frame = 0
    const step = (now: number) => {
      spent += Math.min(now - last, 100)
      last = now
      const n = pace > 0 ? Math.min(line.text.length, Math.floor(spent / pace)) : line.text.length
      setTyped({ beat: line.beat, n })
      if (n < line.text.length) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [line, pace])
  const n = typed.beat === line.beat ? typed.n : 0
  return [n, () => setTyped({ beat: line.beat, n: line.text.length })] as const
}

export function FaqDialog() {
  const ask = useLbChrome((s) => s.ask)
  const held = useLbChrome((s) => s.held)
  const submitting = useLbChrome((s) => s.open)
  const page = viewOf(useLocation().pathname).page
  // mounted, and stretched open (one frame apart, so the stretch plays)
  const [live, setLive] = useState(false)
  const [on, setOn] = useState(false)
  const [q, setQ] = useState(-1)
  const [picked, setPicked] = useState(0)
  const [n, setN] = useState(0)
  const [log, setLog] = useState(false)
  const [kb, setKb] = useState(-1)
  const [line, setLine] = useState<Line>({ text: '', beat: 0 })
  const [height, setHeight] = useState(0)
  const lineRef = useRef<HTMLParagraphElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [typed, finish] = useTyped(line, held ? HELD_TYPE_MS : calm() ? 0 : TYPE_MS)
  const talking = typed < line.text.length
  // with motion off the line shows whole, but a held line still takes its time to be said
  const shown = calm() ? line.text.length : typed
  // the full-text clock runs only while dev is talking, and waits whenever a line waits for the reader
  const spent = useVisibleTime(picked, held && q >= 0 && talking)

  const seq = faqOrder(page)
  const here = askedHere(page)
  const lines = q >= 0 ? faqLines(FAQ[q].a) : []
  const speak = (text: string) => setLine((l) => ({ text, beat: l.beat + 1 }))
  // the picked answer counts as read once its last line is said, or its full text opened
  const readNow = q >= 0 && (log || (n === lines.length - 1 && !talking))
  const fullLeft = held && q >= 0 && !read.has(q) ? Math.ceil((Math.max(FULL_MIN_MS, FAQ[q].a.length * FULL_MS) - spent) / 1000) : 0
  const listed = q < 0
  const choices = seq.length + (held ? 0 : 1)

  // first visit: the dialogue opens by itself and holds. leaving the leaderboard ends it
  useEffect(() => {
    if (!isLbFaqRead()) holdAsk()
    return () => leaveAsk()
  }, [])

  useEffect(() => {
    if (!ask) {
      const frame = requestAnimationFrame(() => setOn(false))
      const timer = window.setTimeout(() => {
        setLive(false)
        if (dialog.current?.contains(document.activeElement)) button.current?.focus()
      }, calm() ? 0 : SHRINK_MS)
      return () => { cancelAnimationFrame(frame); window.clearTimeout(timer) }
    }
    // mounted at the bar's size first, then stretched on the next frame
    let frame = requestAnimationFrame(() => {
      setLive(true); setQ(-1); setN(0); setLog(false); setKb(-1); setLine((l) => ({ text: '', beat: l.beat + 1 }))
      frame = requestAnimationFrame(() => { setOn(true); dialog.current?.focus({ preventScroll: true }) })
    })
    const timer = window.setTimeout(() => setLine((l) => ({ text: askHeld() ? HELD_OPEN : OPEN, beat: l.beat + 1 })), calm() ? 0 : STRETCH_MS)
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer) }
  }, [ask])

  // the box grows to the line being said (the line is laid out in full before it is typed); css turns its bottom
  // edge into the box's height for the list and for an answer
  useLayoutEffect(() => {
    const el = lineRef.current
    if (el) setHeight(Math.ceil(el.offsetTop + el.offsetHeight))
  }, [line, log, live])

  const pick = (i: number) => {
    setQ(i); setN(0); setLog(false); setKb(-1); setPicked((p) => p + 1)
    speak(faqLines(FAQ[i].a)[0])
  }
  const toList = () => {
    if (readNow) read.add(q)
    setQ(-1); setN(0); setLog(false); setKb(-1)
    if (!held) { speak(AGAIN); return }
    const left = FAQ.filter((_, i) => !read.has(i)).length
    if (left > 0) { speak(toGo(left)); return }
    markLbFaqRead(); releaseAsk(); speak(FREE)
  }
  const next = () => {
    if (q < 0 || log) return
    if (talking) { if (!held) finish(); return }
    if (n < lines.length - 1) { setN(n + 1); speak(lines[n + 1]) } else toList()
  }
  const showAll = () => {
    if (fullLeft > 0) return
    if (!log && q >= 0) read.add(q)
    setLog(!log)
  }
  // held, an answer cannot be left before it is read, and the dialogue cannot be closed
  const canLeave = !held || readNow || (q >= 0 && read.has(q))
  const back = () => {
    if (log) setLog(false)
    else if (q >= 0) { if (canLeave) toList() }
    else closeAsk()
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!ask || !live) {
        if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !typing(event.target)) { event.preventDefault(); openAsk() }
        return
      }
      // held, the page's own shortcuts wait, and focus stays in the dialogue
      if (held) {
        event.stopPropagation()
        if (event.key === 'Tab' && dialog.current) {
          const stops = Array.from(dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled)')).filter((el) => el.tabIndex >= 0)
          const first = stops[0]
          const last = stops[stops.length - 1]
          if (!first) { event.preventDefault(); return }
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
          return
        }
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === '?' && !typing(event.target)) { event.preventDefault(); closeAsk(); return }
      if (event.key === 'Escape') { event.preventDefault(); back(); return }
      if (q < 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setKb(kb < 0 ? (event.key === 'ArrowDown' ? 0 : choices - 1) : (kb + (event.key === 'ArrowDown' ? 1 : -1) + choices) % choices)
        return
      }
      if (q < 0 && event.key === 'Enter' && kb >= 0) { event.preventDefault(); if (kb === seq.length) closeAsk(); else pick(seq[kb]); return }
      // space and enter advance dev's lines, unless they press one of the box's own buttons
      if (q >= 0 && !log && (event.key === ' ' || event.key === 'Enter') && !(event.target instanceof HTMLElement && event.target.closest('.lfq-t'))) {
        event.preventDefault(); next()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  return (
    <>
      {submitting ? null : (
        <button ref={button} type="button" className={`lfq-btn${ask ? ' gone' : ''}`} aria-label="Questions" title="Questions (?)"
          aria-expanded={ask} onClick={openAsk}>
          <CircleHelp aria-hidden="true" /><kbd>?</kbd>
        </button>
      )}
      {live ? (
        <div ref={dialog} className={`lfq${on ? ' on' : ''}${listed ? ' menu' : ''}${log ? ' log' : ''}${held ? ' held' : ''}`}
          role="dialog" aria-modal={held || undefined} aria-label="Questions" tabIndex={-1} style={{ '--b': `${height}px` } as CSSProperties}>
          <div className="lfq-haze" onClick={held ? undefined : closeAsk} />
          <div className="lfq-opts" aria-hidden={!listed}>
            {seq.map((i, k) => (
              <button key={i} type="button" tabIndex={listed ? 0 : -1} style={{ '--i': seq.length - k } as CSSProperties}
                className={`lfq-opt${read.has(i) ? ' done' : ''}${kb === k ? ' kb' : ''}`}
                onMouseEnter={() => setKb(k)} onClick={() => pick(i)}>
                {here.includes(i) ? <i>here</i> : null}<span>{FAQ[i].q}</span>
              </button>
            ))}
            {held ? null : (
              <button type="button" tabIndex={listed ? 0 : -1} style={{ '--i': 0 } as CSSProperties} className={`lfq-opt bye${kb === seq.length ? ' kb' : ''}`}
                onMouseEnter={() => setKb(seq.length)} onClick={closeAsk}><span>never mind</span></button>
            )}
          </div>
          {q >= 0 ? <p className="lfq-picked">{FAQ[q].q}</p> : null}
          <div className="lfq-box" onClick={(event) => { if (!(event.target as HTMLElement).closest('button, .lfq-log')) next() }}>
            <div className="lfq-in">
              <div className={`lfq-top${talking ? ' talking' : ''}`}>
                <Ripple /><b>dev</b><span />
                {q >= 0 ? <em>{n + 1} / {lines.length}</em> : null}
                {q >= 0 ? (
                  <button type="button" className="lfq-t" aria-pressed={log} disabled={fullLeft > 0} onClick={showAll}>
                    {fullLeft > 0 ? `full text in ${fullLeft}s` : 'full text'}
                  </button>
                ) : null}
                {!held ? (
                  <button type="button" className="lfq-t lfq-x" aria-label="Close" onClick={closeAsk}><X aria-hidden="true" /><kbd>esc</kbd></button>
                ) : q >= 0 && canLeave ? (
                  <button type="button" className="lfq-t lfq-x" onClick={toList}>questions<kbd>esc</kbd></button>
                ) : null}
              </div>
              {log && q >= 0 ? (
                <div className="lfq-log"><p>{FAQ[q].a}</p></div>
              ) : (
                <p ref={lineRef} className="lfq-line" aria-hidden="true">{line.text.slice(0, shown)}<span className="lfq-rest">{line.text.slice(shown)}</span></p>
              )}
              {q >= 0 && !log ? <ChevronDown className={`lfq-more${talking ? '' : ' on'}`} aria-hidden="true" /> : null}
              <p className="lfq-said" aria-live="polite">{log ? '' : line.text}</p>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
