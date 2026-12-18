/*
  Author: Runor Ewhro
  description: the board's server, sequence and Energy Regen filters on the Builds line, with a histogram for the
               Energy Regen range.
*/

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import type { BoardStatSample } from '@/domain/leaderboard/api'
import { ER_STEP, erSet, erText, type Filter } from '../core/boardFilter'
import { SERVERS } from '../core/game'
import { plural } from '../core/text'

type Key = 'region' | 'sequence' | 'er'
const SEQS = [0, 1, 2, 3, 4, 5, 6]

// the sample's builds in ER_STEP bands, each band's count scaled up to the size of the full list
function bandsOf(sample: BoardStatSample | undefined, total: number) {
  const ers = sample?.stats.energyRegen ?? []
  if (!ers.length) return null
  const lo = Math.floor(Math.min(...ers) / ER_STEP) * ER_STEP, hi = Math.floor(Math.max(...ers) / ER_STEP) * ER_STEP + ER_STEP
  const counts = new Map<number, number>()
  for (const er of ers) { const b = Math.floor(er / ER_STEP) * ER_STEP; counts.set(b, (counts.get(b) ?? 0) + 1) }
  const scale = total > ers.length ? total / ers.length : 1
  const bands: Array<{ at: number; n: number }> = []
  for (let at = lo; at < hi; at += ER_STEP) bands.push({ at, n: Math.round((counts.get(at) ?? 0) * scale) })
  return { lo, hi, bands, exact: scale === 1 }
}

export function BoardFilters({ filter, set, sample, sampled }: {
  filter: Filter
  set: (patch: Partial<Filter>) => void
  // the stat sample under the other filters, and the number of builds in that list
  sample: BoardStatSample | undefined
  sampled: number
}) {
  const [open, setOpen] = useState<Key | null>(null)
  const root = useRef<HTMLSpanElement>(null)
  const data = useMemo(() => bandsOf(sample, sampled), [sample, sampled])

  // a press elsewhere or Escape closes the open value
  useEffect(() => {
    if (!open) return
    const away = (event: globalThis.PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(null) }
    const key = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(null) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key) }
  }, [open])

  const pick = (patch: Partial<Filter>) => { set(patch); setOpen(null) }
  const value = (k: Key) => k === 'region' ? (filter.region ? SERVERS[filter.region]?.code ?? filter.region : 'All')
    : k === 'sequence' ? (filter.sequence != null ? `S${filter.sequence}` : 'Any') : erText(filter.erMin, filter.erMax)
  const on = (k: Key) => k === 'region' ? Boolean(filter.region) : k === 'sequence' ? filter.sequence != null : erSet(filter)

  const cell = (k: Key, label: string, body: ReactNode) => (
    <div className={`brf-c${open === k ? ' open' : ''}`} data-cell={k}>
      <span className="brf-l">{label}</span>
      <span className="brf-s">
        {open === k ? body : (
          <button type="button" className={`brf-v${on(k) ? ' set' : ''}`} aria-expanded="false" disabled={k === 'er' && !data}
            title={k === 'er' && !data ? 'no Energy Regen readings yet' : undefined} onClick={() => setOpen(k)}>
            <b>{value(k)}</b><i className="brf-cv" aria-hidden />
          </button>
        )}
      </span>
    </div>
  )
  const done = <button type="button" className="brf-done" aria-label="Close" onClick={() => setOpen(null)}>‹</button>

  return (
    <span className="brf" ref={root}>
      {cell('region', 'Server', (
        <span className="brf-row" role="group" aria-label="Server">
          <button type="button" className={`brf-o${!filter.region ? ' on' : ''}`} aria-pressed={!filter.region} onClick={() => pick({ region: null })}>All</button>
          {Object.entries(SERVERS).map(([k, v]) => (
            <button key={k} type="button" className={`brf-o${filter.region === k ? ' on' : ''}`} aria-pressed={filter.region === k} title={v.name}
              onClick={() => pick({ region: k })}>{v.code}</button>
          ))}
          {done}
        </span>
      ))}
      {cell('sequence', 'Sequence', (
        <span className="brf-row" role="group" aria-label="Sequence">
          <button type="button" className={`brf-o${filter.sequence == null ? ' on' : ''}`} aria-pressed={filter.sequence == null} onClick={() => pick({ sequence: null })}>Any</button>
          {SEQS.map((s) => (
            <button key={s} type="button" className={`brf-o${filter.sequence === s ? ' on' : ''}`} aria-pressed={filter.sequence === s} onClick={() => pick({ sequence: s })}>S{s}</button>
          ))}
          {done}
        </span>
      ))}
      {cell('er', 'Energy Regen', data ? (
        <span className="brf-row brf-er">
          <ErRuler data={data} min={filter.erMin} max={filter.erMax} onCommit={(erMin, erMax) => set({ erMin, erMax })} />
          {done}
        </span>
      ) : null)}
    </span>
  )
}

type Bands = NonNullable<ReturnType<typeof bandsOf>>

// the histogram: a drag sets a range, a tap selects one band or clears the only selected one, and arrow keys move an
// edge. the range is committed when the drag ends, so the list reloads once
function ErRuler({ data, min, max, onCommit }: { data: Bands; min: number | null; max: number | null; onCommit: (min: number | null, max: number | null) => void }) {
  const { lo, hi, bands, exact } = data
  const [draft, setDraft] = useState<[number, number] | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const bars = useRef<HTMLDivElement>(null)
  const drag = useRef<{ mode: 'lo' | 'hi' | 'sweep'; anchor: number; moved: boolean } | null>(null)
  const keyTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(keyTimer.current), [])

  const clampTo = (v: number) => Math.max(lo, Math.min(hi, v))
  const [a, b] = draft ?? [clampTo(min ?? lo), clampTo(max ?? hi)]
  // the edges as last drawn, for key presses before the next render
  const edges = useRef<[number, number]>([a, b])
  useLayoutEffect(() => { edges.current = [a, b] }, [a, b])
  const active = a > lo || b < hi
  const pos = (v: number) => ((v - lo) / (hi - lo)) * 100
  const most = Math.max(1, ...bands.map((x) => x.n))
  const step = hi - lo > 80 ? 20 : 10
  const ticks: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v)

  const commit = (x: number, y: number) => { setDraft(null); onCommit(x > lo ? x : null, y < hi ? y : null) }
  const valueAt = (clientX: number) => {
    const box = bars.current!.getBoundingClientRect()
    return lo + Math.max(0, Math.min(1, (clientX - box.left) / box.width)) * (hi - lo)
  }
  const bandAt = (v: number) => Math.max(lo, Math.min(hi - ER_STEP, Math.floor(v / ER_STEP) * ER_STEP))
  const edgeAt = (v: number) => Math.round(v / ER_STEP) * ER_STEP

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button) return
    const v = valueAt(event.clientX), handle = (event.target as HTMLElement).closest<HTMLElement>('[data-h]')?.dataset.h as 'lo' | 'hi' | undefined
    const box = bars.current!.getBoundingClientRect(), px = (x: number) => box.left + (pos(x) / 100) * box.width
    let mode: 'lo' | 'hi' | 'sweep' = handle ?? 'sweep'
    if (!handle && active && Math.min(Math.abs(px(a) - event.clientX), Math.abs(px(b) - event.clientX)) < 8) mode = Math.abs(px(a) - event.clientX) <= Math.abs(px(b) - event.clientX) ? 'lo' : 'hi'
    drag.current = { mode, anchor: bandAt(v), moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (mode !== 'sweep') event.preventDefault()
    setDraft([a, b])
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const v = valueAt(event.clientX)
    setDraft((cur) => {
      const [x, y] = cur ?? [a, b]
      if (d.mode === 'lo') return [Math.max(lo, Math.min(edgeAt(v), y - ER_STEP)), y]
      if (d.mode === 'hi') return [x, Math.min(hi, Math.max(edgeAt(v), x + ER_STEP))]
      const at = bandAt(v)
      if (at !== d.anchor) d.moved = true
      return d.moved ? [Math.min(d.anchor, at), Math.max(d.anchor, at) + ER_STEP] : [x, y]
    })
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    if (d.mode === 'sweep' && !d.moved) {
      const only = a === d.anchor && b === d.anchor + ER_STEP && active
      commit(only ? lo : d.anchor, only ? hi : d.anchor + ER_STEP)
    } else if (draft) commit(draft[0], draft[1])
  }
  // keys move an edge at once, and the list updates after a pause in presses
  const key = (edge: 'lo' | 'hi') => (event: KeyboardEvent<HTMLButtonElement>) => {
    const d = { ArrowLeft: -ER_STEP, ArrowDown: -ER_STEP, ArrowRight: ER_STEP, ArrowUp: ER_STEP }[event.key]
    const [a, b] = edges.current
    let next: [number, number] | null = null
    if (d) next = edge === 'lo' ? [Math.max(lo, Math.min(a + d, b - ER_STEP)), b] : [a, Math.min(hi, Math.max(b + d, a + ER_STEP))]
    else if (event.key === 'Home' && edge === 'lo') next = [lo, b]
    else if (event.key === 'End' && edge === 'hi') next = [a, hi]
    if (!next) return
    event.preventDefault()
    const [x, y] = next
    edges.current = next
    setDraft(next)
    window.clearTimeout(keyTimer.current)
    keyTimer.current = window.setTimeout(() => commit(x, y), 350)
  }

  const shown = hover != null ? bands.find((x) => x.at === hover) : null
  return (
    <>
      <div className={`brf-erx${active ? ' on' : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="brf-bars" ref={bars} onPointerLeave={() => setHover(null)}>
          {bands.map((x) => (
            <span key={x.at} className={`brf-bar${active && x.at >= a && x.at < b ? ' in' : ''}${x.n ? '' : ' zero'}`} onPointerEnter={() => setHover(x.at)}>
              <i style={{ height: `${(x.n / most) * 100}%` }} />
            </span>
          ))}
        </div>
        <div className="brf-track">
          <i className="brf-sel" style={{ left: `${pos(a)}%`, width: `${pos(b) - pos(a)}%`, opacity: active ? 1 : 0 }} />
          <button type="button" className={`brf-h${active ? '' : ' idle'}`} data-h="lo" style={{ left: `${pos(a)}%` }} role="slider" aria-label="Lowest Energy Regen"
            aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={a} onKeyDown={key('lo')} />
          <button type="button" className={`brf-h${active ? '' : ' idle'}`} data-h="hi" style={{ left: `${pos(b)}%` }} role="slider" aria-label="Highest Energy Regen"
            aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={b} onKeyDown={key('hi')} />
        </div>
        <div className="brf-ax" aria-hidden>
          {ticks.map((v) => <span key={v} className={`${active && (v === a || v === b) ? 'on' : ''}${v === lo ? ' lo' : v === hi ? ' hi' : ''}`} style={{ left: `${pos(v)}%` }}>{v}</span>)}
        </div>
      </div>
      <span className="brf-read" aria-live="polite">
        {shown ? <><b className="hv">{shown.at}–{shown.at + ER_STEP}%</b><span className="n">{exact ? '' : '~'}{plural(shown.n, 'build')}</span></>
          : active ? <><b>{erText(a > lo ? a : null, b < hi ? b : null)}</b>
            <button type="button" className="x" aria-label="Any Energy Regen" onClick={() => { setDraft(null); onCommit(null, null) }}>×</button></>
          : <b className="dim">any</b>}
      </span>
    </>
  )
}
