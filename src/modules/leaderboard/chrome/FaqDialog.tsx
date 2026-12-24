/*
  Author: Runor Ewhro
  description: the leaderboard questions dialogue. on the first visit it opens automatically and stays open until
               every `must` answer is read.
*/

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import { ChevronDown, CircleHelp, X } from 'lucide-react'
import { isLbFaqRead, markLbFaqRead } from '@/application/persistence/lbFaq'
import { FAQ, askedHere, faqLines, faqOrder } from './faq'
import { viewOf } from '../core/routes'
import { faqIsRequired, closeFaq, requireFaq, leaveFaq, openFaq, completeFaq, useSubmit } from '../viewer/submit'

// answers read this visit (dimmed in the list); a first visit is complete when every `must` answer is read
const read = new Set<number>()
// the closing animation's duration, after which the dialog unmounts
const SHRINK_MS = 600
// the opening animation's duration, before the first line of dialogue
const STRETCH_MS = 380
// typing pace: fast on request, reading pace on the first visit
const TYPE_MS = 8
const HELD_TYPE_MS = 22
// visible time per character before the full text of a first-visit answer can be shown
const FULL_MS = 12
const FULL_MIN_MS = 4000

const OPEN = 'what\'s up?'
const HELD_OPEN = 'hello there. before you look around, read the two marked ones. you can leave once you have ദ്ദി(ᵔᗜᵔ)'
const AGAIN = 'anything else?'
const FREE = 'that\'s the ones that matter. you\'re free to go. but... if you happened to ignore all this even after all the effort i put into making you read this AND chose to ask me this again on discord, i\'ll unfortunately ignore you ৻(  •̀ ᗜ •́  ৻)'
const toGo = (left: number) => (left === 1 ? 'one more to go.' : `${left} more to go.`)

const calm = () => document.documentElement.classList.contains('reduce-animation')
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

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

// visible time with `on` set since `key` changed, paused while `on` is off; frame deltas are clamped, so a hidden tab
// adds nothing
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

// types a line at `pace` ms a character in visible time. the rest is laid out transparently, so the box has its final
// height from the start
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
  const ask = useSubmit((s) => s.faqOpen)
  const held = useSubmit((s) => s.faqRequired)
  const submitting = useSubmit((s) => s.open)
  const page = viewOf(useLocation().pathname).page
  // mounted, then open one frame later, so the opening transition runs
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
  // on the first visit, a `must` answer is typed at reading pace and has to be read through
  const forced = held && q >= 0 && !!FAQ[q].must
  const [typed, finish] = useTyped(line, forced ? HELD_TYPE_MS : calm() ? 0 : TYPE_MS)
  const talking = typed < line.text.length
  const shown = calm() ? line.text.length : typed
  // the full-text clock runs only while a line is being typed, and pauses while one waits for the reader
  const spent = useVisibleTime(picked, forced && talking)

  const seq = faqOrder(page)
  const here = askedHere(page)
  const lines = q >= 0 ? faqLines(FAQ[q].a) : []
  const speak = (text: string) => setLine((l) => ({ text, beat: l.beat + 1 }))
  // the selected answer counts as read after its last line, or when its full text is opened
  const readNow = q >= 0 && (log || (n === lines.length - 1 && !talking))
  const fullLeft = forced && !read.has(q) ? Math.ceil((Math.max(FULL_MIN_MS, FAQ[q].a.length * FULL_MS) - spent) / 1000) : 0
  const listed = q < 0
  const choices = seq.length + (held ? 0 : 1)

  // first visit: the dialogue opens automatically, and leaving the leaderboard ends it
  useEffect(() => {
    if (!isLbFaqRead()) requireFaq()
    return () => leaveFaq()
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
    // mount at the closed size, then open on the next frame
    let frame = requestAnimationFrame(() => {
      setLive(true); setQ(-1); setN(0); setLog(false); setKb(-1); setLine((l) => ({ text: '', beat: l.beat + 1 }))
      frame = requestAnimationFrame(() => { setOn(true); dialog.current?.focus({ preventScroll: true }) })
    })
    const timer = window.setTimeout(() => setLine((l) => ({ text: faqIsRequired() ? HELD_OPEN : OPEN, beat: l.beat + 1 })), calm() ? 0 : STRETCH_MS)
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer) }
  }, [ask])

  // measure the box for the current line, which is laid out in full before it is typed; css uses its bottom edge as the
  // box's height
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
    const left = FAQ.filter((f, i) => f.must && !read.has(i)).length
    if (left > 0) { speak(toGo(left)); return }
    markLbFaqRead(); completeFaq(); speak(FREE)
  }
  const next = () => {
    if (q < 0 || log) return
    if (talking) { if (!forced) finish(); return }
    if (n < lines.length - 1) { setN(n + 1); speak(lines[n + 1]) } else toList()
  }
  const showAll = () => {
    if (fullLeft > 0) return
    if (!log && q >= 0) read.add(q)
    setLog(!log)
  }
  // on the first visit, a `must` answer has to be read before leaving it, and the dialogue stays open
  const canLeave = !forced || readNow || read.has(q)
  const back = () => {
    if (log) setLog(false)
    else if (q >= 0) { if (canLeave) toList() }
    else closeFaq()
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!ask || !live) {
        if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !typing(event.target)) { event.preventDefault(); openFaq() }
        return
      }
      // on the first visit, pause the page's shortcuts and trap focus in the dialogue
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
      if (event.key === '?' && !typing(event.target)) { event.preventDefault(); closeFaq(); return }
      if (event.key === 'Escape') { event.preventDefault(); back(); return }
      if (q < 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setKb(kb < 0 ? (event.key === 'ArrowDown' ? 0 : choices - 1) : (kb + (event.key === 'ArrowDown' ? 1 : -1) + choices) % choices)
        return
      }
      if (q < 0 && event.key === 'Enter' && kb >= 0) { event.preventDefault(); if (kb === seq.length) closeFaq(); else pick(seq[kb]); return }
      // space and enter advance the lines, unless focus is on one of the box's buttons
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
          aria-expanded={ask} onClick={openFaq}>
          <CircleHelp aria-hidden="true" /><kbd>?</kbd>
        </button>
      )}
      {live ? (
        <div ref={dialog} className={`lfq${on ? ' on' : ''}${listed ? ' menu' : ''}${log ? ' log' : ''}${held ? ' held' : ''}`}
          role="dialog" aria-modal={held || undefined} aria-label="Questions" tabIndex={-1} style={{ '--b': `${height}px` } as CSSProperties}>
          <div className="lfq-haze" onClick={held ? undefined : closeFaq} />
          <div className="lfq-opts" aria-hidden={!listed}>
            {seq.map((i, k) => (
              <button key={i} type="button" tabIndex={listed ? 0 : -1} style={{ '--i': seq.length - k } as CSSProperties}
                className={`lfq-opt${read.has(i) ? ' done' : ''}${kb === k ? ' kb' : ''}`}
                onMouseEnter={() => setKb(k)} onClick={() => pick(i)}>
                {held && FAQ[i].must ? <i className="must">must read</i> : here.includes(i) ? <i>here</i> : null}<span>{FAQ[i].q}</span>
              </button>
            ))}
            {held ? null : (
              <button type="button" tabIndex={listed ? 0 : -1} style={{ '--i': 0 } as CSSProperties} className={`lfq-opt bye${kb === seq.length ? ' kb' : ''}`}
                onMouseEnter={() => setKb(seq.length)} onClick={closeFaq}><span>never mind</span></button>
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
                  <button type="button" className="lfq-t lfq-x" aria-label="Close" onClick={closeFaq}><X aria-hidden="true" /><kbd>esc</kbd></button>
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
