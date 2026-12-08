/*
  Author: Runor Ewhro
  description: the hover panel for a board row's numbers (crit, CV, the scaling stat, ER and DPR): the build beside
               its 100% and 200% benchmark builds, which the api scores once per anchor state (GET
               /builds/:id/cells/:scenarioId/benchmarks). it docks in the page margin level with the hovered row, or
               under the row without a wide enough margin.
*/

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import type { BuildStats, CellBenchmarksResponse } from '@/domain/leaderboard/api'
import { getCvToneColor } from '@/modules/simulation/features/echoes/lib/metric'
import { statIconSrc } from '@/modules/simulation/workspace/ui'
import { formatTruncCompact } from '@/shared/lib/number'
import { lbq } from '../../api/queries'
import { grp, resAttr, resColor, SCALE_LABEL, scaleStat, type ScaleStat } from '../../model/format'
import { playerName } from '../../model/players'
import { remPx, unrankedWord, type Row } from '../../model/listed'
import { addHoverSurface } from '../../hover/intent'

export type PanelKind = 'crit' | 'cv' | 'stat' | 'er' | 'dpr'

// each drawn row's element and the row it draws, which the layer reads its subject from; a row that leaves the page
// leaves this with its element
const rowOfEl = new WeakMap<Element, Row>()

// BuildRow's element binds its row for the dock
export const bindPanelRow = (el: Element | null, x: Row) => { if (el) rowOfEl.set(el, x) }

// hover attributes for a row's number cell; a build with no scored cell has nothing to compare
export function sdCell(x: Row, kind: PanelKind): Record<string, string> {
  return x.scenario && x.stats ? { 'data-sd': kind } : {}
}

type StatKey = keyof BuildStats
const STAT_LABEL: Partial<Record<StatKey, string>> = {
  critRate: 'Crit Rate', critDmg: 'Crit DMG', critValue: 'Crit Value', atk: 'ATK', hp: 'HP', def: 'DEF',
  basicAttack: 'Basic ATK', heavyAttack: 'Heavy ATK', resonanceSkill: 'Skill', resonanceLiberation: 'Liberation',
}
const STAT_ICON: Partial<Record<StatKey, string>> = {
  critRate: 'critRate', critDmg: 'critDmg', atk: 'atk', hp: 'hp', def: 'def', energyRegen: 'energyRegen',
  basicAttack: 'basicAtk', heavyAttack: 'heavyAtk', resonanceSkill: 'resonanceSkill', resonanceLiberation: 'resonanceLiberation',
}
const PERCENT = new Set<StatKey>(['critRate', 'critDmg', 'energyRegen', 'attributeBonus', 'basicAttack', 'heavyAttack', 'resonanceSkill', 'resonanceLiberation'])
const SCALES: ScaleStat[] = ['atk', 'hp', 'def']
const BONUSES: StatKey[] = ['attributeBonus', 'basicAttack', 'heavyAttack', 'resonanceSkill', 'resonanceLiberation']

const TITLE: Record<PanelKind, string> = { crit: 'Crit', cv: 'Crit Value', stat: '', er: 'Energy Regen', dpr: 'DPR' }
const RIGHT: Record<PanelKind, string> = { crit: 'build stats', cv: 'build stats', stat: 'build stats', er: 'scored range', dpr: 'personal and team' }
const COLS = [['build', 'Build'], ['bench', '100%'], ['perfect', '200%']] as const
type Col = typeof COLS[number][0]

const value = (key: StatKey, v: number) =>
  key === 'critValue' ? formatTruncCompact(v, 0) : PERCENT.has(key) ? `${formatTruncCompact(v, 1)}%` : grp(v)
const pct = (v: number) => `${formatTruncCompact(v, 1)}%`
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

function Glyph({ src, ink }: { src: string | null; ink?: string }) {
  return <span className="sdk-g" style={src ? { '--m': `url(${src})`, ...(ink ? { '--gc': ink } : {}) } as CSSProperties : { visibility: 'hidden' }} />
}

interface Sheet { title: string; right: string; body: ReactNode }

// the hovered stats lead, then the stats the row leaves out that any of the three builds has
function statSheet(x: Row, kind: 'crit' | 'cv' | 'stat', data: CellBenchmarksResponse | undefined, pending: boolean): Sheet {
  const scale = scaleStat(x.resonatorId)
  const lead: StatKey[] = kind === 'crit' ? ['critRate', 'critDmg'] : kind === 'cv' ? ['critValue'] : [scale]
  const of: Record<Col, BuildStats | null> = { build: x.stats, bench: data?.bench?.stats ?? null, perfect: data?.perfect?.stats ?? null }
  const rest = [...SCALES.filter((key) => key !== scale), ...BONUSES]
    .filter((key) => COLS.some(([col]) => Math.abs(of[col]?.[key] ?? 0) > 1e-9))
  const attr = resAttr(x.resonatorId)
  const label = (key: StatKey) => key === 'attributeBonus' ? `${cap(attr)} DMG` : STAT_LABEL[key] ?? key
  const icon = (key: StatKey) => key === 'attributeBonus' ? <Glyph src={statIconSrc(attr)} ink={resColor(x.resonatorId)} />
    : <Glyph src={STAT_ICON[key] ? statIconSrc(STAT_ICON[key]!) : null} />
  const cell = (key: StatKey, col: Col) => {
    const stats = of[col]
    if (col !== 'build' && pending) return <span key={col} className="sdk-pd">{'000.0%'}</span>
    const v = stats?.[key]
    if (v == null || Math.abs(v) < 1e-9) return <span key={col} className="sdk-nil">–</span>
    const tone = key === 'critValue' && stats?.critGrade != null ? { color: getCvToneColor(stats.critGrade) } : undefined
    return <span key={col} className={col === 'build' ? undefined : 'sdk-lit'} style={tone}>{value(key, v)}</span>
  }
  const row = (key: StatKey, leads: boolean) => [
    <span key={`${key}k`} className={`sdk-k${leads ? ' ld' : ''}`}>{icon(key)}{label(key)}</span>,
    ...COLS.map(([col]) => <span key={`${key}${col}`} className="sdk-v">{cell(key, col)}</span>),
  ]
  return {
    title: kind === 'stat' ? SCALE_LABEL[scale] : TITLE[kind], right: RIGHT[kind],
    body: (
      <div className="sdk-grid" style={{ '--n': 3 } as CSSProperties}>
        <span />{COLS.map(([col, name]) => <span key={col} className={`sdk-hd is-${col}`}>{name}</span>)}
        {lead.flatMap((key) => row(key, true))}
        {rest.length ? <i className="sdk-sep" /> : null}
        {rest.flatMap((key) => row(key, false))}
      </div>
    ),
  }
}

// rows per build, personal and team damage per rotation loop
function dprSheet(x: Row, data: CellBenchmarksResponse | undefined, pending: boolean): Sheet {
  const of: Record<Col, { dpr: number | null; team: number | null }> = {
    build: { dpr: x.dpr, team: data?.team ?? null },
    bench: { dpr: data?.bench?.dpr ?? null, team: data?.bench?.team ?? null },
    perfect: { dpr: data?.perfect?.dpr ?? null, team: data?.perfect?.team ?? null },
  }
  const cell = (col: Col, which: 'dpr' | 'team') => {
    const v = of[col][which]
    if (pending && (col !== 'build' || which === 'team')) return <span className="sdk-pd">{'0,000,000'}</span>
    return v == null ? <span className="sdk-nil">–</span> : <span className={col === 'build' ? undefined : 'sdk-lit'}>{grp(v)}</span>
  }
  return {
    title: TITLE.dpr, right: RIGHT.dpr,
    body: (
      <div className="sdk-grid" style={{ '--n': 2 } as CSSProperties}>
        <span /><span className="sdk-hd">Personal</span><span className="sdk-hd">Team</span>
        {COLS.flatMap(([col, name]) => [
          <span key={`${col}k`} className={`sdk-k sdk-hd is-${col}`}>{name}</span>,
          <span key={`${col}p`} className="sdk-v">{cell(col, 'dpr')}</span>,
          <span key={`${col}t`} className="sdk-v">{cell(col, 'team')}</span>,
        ])}
      </div>
    ),
  }
}

// the build's energy regen against the levels its scenario scores: one level per 0.4%, the benchmarks held at the
// build's own
function erSheet(x: Row, data: CellBenchmarksResponse | undefined, pending: boolean): Sheet {
  const own = x.stats!.energyRegen
  const er = data?.energyRegen ?? null
  const rows: Array<[string, ReactNode]> = [['Build', pct(own)]]
  if (pending) rows.push(['Scored range', <span className="sdk-pd">{'000% to 000.0%'}</span>], ['100% and 200%', <span className="sdk-pd">{'000.0%'}</span>])
  else if (!er) rows.push(['Scored range', <span className="sdk-nil">not a requirement</span>])
  else {
    if (own > er.high + 1e-4) rows.push(['Counts as', pct(er.high)])
    rows.push(['Scored range', `${pct(er.low)} to ${pct(er.high)}`], ['100% and 200%', <span className="sdk-lit">{pct(er.at)}</span>])
  }
  const at = er && er.high > er.low ? Math.min(100, Math.max(0, ((er.at - er.low) / (er.high - er.low)) * 100)) : null
  return {
    title: TITLE.er, right: RIGHT.er,
    body: (
      <>
        <div className="sdk-grid" style={{ '--n': 1 } as CSSProperties}>
          {rows.flatMap(([key, v], index) => [
            <span key={`${key}k`} className={`sdk-k${index ? '' : ' ld'}`}>{index ? null : <Glyph src={statIconSrc('energyRegen')} />}{key}</span>,
            <span key={`${key}v`} className="sdk-v">{v}</span>,
          ])}
        </div>
        {er && at != null ? (
          <div className="sdk-range">
            <div className="sdk-track"><em style={{ width: `${at}%` }} /><i style={{ left: `${at}%` }} /></div>
            <div className="sdk-ends"><span>{pct(er.low)}</span><span>{pct(er.high)}</span></div>
          </div>
        ) : null}
      </>
    ),
  }
}

function Content({ x, kind }: { x: Row; kind: PanelKind }) {
  const query = useQuery({ ...lbq.cellBenchmarks(x.buildId, x.scenario!.id), enabled: Boolean(x.scenario) })
  const pending = query.isPending && !query.isError
  const sheet = kind === 'dpr' ? dprSheet(x, query.data, pending) : kind === 'er' ? erSheet(x, query.data, pending)
    : statSheet(x, kind, query.data, pending)
  const why = unrankedWord(x)
  return (
    <>
      <div className="sdk-id"><span className="sdk-rk">{x.rank != null ? `#${x.rank}` : why}</span><b>{playerName(x)}</b><small>S{x.sequence}</small></div>
      <div className="sdk-h">{sheet.title}<span className="sdk-fill" /><span>{sheet.right}</span></div>
      {sheet.body}
    </>
  )
}

interface Subject { x: Row; kind: PanelKind; cell: HTMLElement; n: number }

const SPRING = { k: 300, d: 30 }
// a leave waits this long, so crossing the gap between two cells leaves the panel open
const GRACE = 160
// how long the pointer rests on a number before a closed dock opens (it reads the cell's benchmarks)
const DOCK_DELAY_MS = 150
// the panel's widest, and the margin it needs to dock beside the board
const WIDTH_REM = 15.5
const DOCK_MIN_REM = 13

export function StatPanelLayer() {
  const location = useLocation()
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<{ cur: Subject; prev: Subject | null; fresh: boolean } | null>(null)
  // `floor`: the docked panel's highest top, under the list's column head; `anchor`: its name line's middle, from its top
  const live = useRef({ n: 0, shut: 0, raf: 0, swap: 0, clear: 0, at: null as number | null, v: 0, to: 0, last: 0,
    cell: null as HTMLElement | null, shown: false, floor: 12, anchor: 19 })

  const still = () => Boolean(ref.current?.closest('.reduce-animation, .no-entrance-anim'))

  // the table is dropped once the panel has faded out
  const hide = () => {
    const l = live.current
    window.clearTimeout(l.shut); window.clearTimeout(l.swap); window.clearTimeout(l.clear)
    cancelAnimationFrame(l.raf); l.raf = 0; l.at = null
    l.cell?.classList.remove('sdk-on')
    l.cell = null; l.shown = false
    ref.current?.classList.remove('on')
    l.clear = window.setTimeout(() => setView(null), GRACE)
  }

  // the docked panel rides the tab, its name line level with the row where the window has room
  const draw = () => {
    const el = ref.current
    const l = live.current
    if (!el || l.at == null) return
    const tab = el.querySelector<HTMLElement>('.sdk-tab'), panel = el.querySelector<HTMLElement>('.sdk-p'), path = el.querySelector('.sdk-ln path')
    if (!tab || !panel || !path) return
    tab.style.transform = `translateY(${l.at}px)`
    const ty = l.at + tab.offsetHeight / 2
    // the height the panel grows to, not one it passes through
    const h = parseFloat(el.querySelector<HTMLElement>('.sdk-sw')?.style.height ?? '') || panel.offsetHeight
    // the app's toasts stack in the same corner, over the panel
    const toasts = document.querySelector('.tst-stack--bottom-right')?.getBoundingClientRect()
    const low = toasts?.height ? Math.min(window.innerHeight - 12, toasts.top - 10) : window.innerHeight - 12
    const top = Math.max(l.floor, Math.min(low - h, ty - l.anchor))
    panel.style.top = `${top}px`
    const x0 = parseFloat(tab.style.left) + 3, dx = parseFloat(panel.style.left), bx = (x0 + dx) / 2
    const ey = Math.max(top + 18, Math.min(top + h - 18, ty)), s = Math.sign(ey - ty)
    path.setAttribute('d', Math.abs(ey - ty) < 8 ? `M${x0} ${ty} H${dx}`
      : `M${x0} ${ty} H${bx - 4} Q${bx} ${ty} ${bx} ${ty + s * 4} V${ey - s * 4} Q${bx} ${ey} ${bx + 4} ${ey} H${dx}`)
  }
  const glide = (to: number, snap: boolean) => {
    const l = live.current
    l.to = to
    if (snap || l.at == null || still()) { cancelAnimationFrame(l.raf); l.raf = 0; l.at = to; l.v = 0; draw(); return }
    if (l.raf) return
    l.last = performance.now()
    const step = (t: number) => {
      const dt = Math.min(0.032, (t - l.last) / 1000)
      l.last = t
      l.v += (SPRING.k * (l.to - l.at!) - SPRING.d * l.v) * dt
      l.at! += l.v * dt
      if (Math.abs(l.to - l.at!) < 0.25 && Math.abs(l.v) < 0.25) { l.at = l.to; l.raf = 0; draw(); return }
      draw()
      l.raf = requestAnimationFrame(step)
    }
    l.raf = requestAnimationFrame(step)
  }

  // places the panel beside the hovered row (or under it without a margin) and the tab on the row
  useLayoutEffect(() => {
    const el = ref.current
    if (!view || !el) return
    const { cell } = view.cur
    const row = cell.closest<HTMLElement>('.row.brow'), list = row?.parentElement
    const panel = el.querySelector<HTMLElement>('.sdk-p'), box = el.querySelector<HTMLElement>('.sdk-sw'), tab = el.querySelector<HTMLElement>('.sdk-tab')
    if (!row || !list || !panel || !box || !tab) return
    const rem = remPx(), lr = list.getBoundingClientRect(), r = row.getBoundingClientRect()
    const gap = window.innerWidth - lr.right
    const docked = gap >= DOCK_MIN_REM * rem + 24
    el.classList.toggle('drop', !docked)
    const content = box.querySelector<HTMLElement>(':scope > .sdk-mv:not(.out)')
    if (docked) {
      panel.style.width = `${Math.min(WIDTH_REM * rem, gap - 24)}px`
      panel.style.left = `${lr.right + 15}px`
      // never over the list's column head: the nearest one up from the row (a board's sits in its stuck bar, outside
      // the list), counted while it is above the row
      let head: HTMLElement | null = null
      for (let up: HTMLElement | null = list; up && !head && !up.classList.contains('lbs'); up = up.parentElement) head = up.querySelector<HTMLElement>('.colh.brow')
      const hb = head?.getBoundingClientRect().bottom ?? 0
      live.current.floor = Math.max(12, hb <= r.top ? hb + 10 : 0)
      live.current.anchor = 1.2 * rem
      tab.style.left = `${lr.right + 4}px`
      tab.style.height = `${r.height - 18}px`
    } else {
      // dropped under the row, right edges aligned with the number, above it when there is no room below
      const width = Math.min(WIDTH_REM * rem, window.innerWidth - 24)
      const c = cell.getBoundingClientRect(), h = content?.offsetHeight ?? 0
      panel.style.width = `${width}px`
      panel.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, c.right - width))}px`
      panel.style.top = `${r.bottom + 6 + h <= window.innerHeight - 12 ? r.bottom + 6 : Math.max(12, r.top - 6 - h)}px`
    }
    if (content) box.style.height = `${content.offsetHeight}px`
    if (view.fresh) {
      el.classList.remove('on')
      void el.offsetHeight
    }
    el.classList.add('on')
    if (docked) glide(r.top + 9, view.fresh)
    else { cancelAnimationFrame(live.current.raf); live.current.raf = 0; live.current.at = null }
  }, [view])

  // a pending table that fills in grows the panel: its box follows the content's height
  const opened = view?.cur.n
  useEffect(() => {
    const el = ref.current
    if (!el || opened == null) return
    const box = el.querySelector<HTMLElement>('.sdk-sw')
    const content = box?.querySelector<HTMLElement>(':scope > .sdk-mv:not(.out)')
    if (!box || !content) return
    const resized = new ResizeObserver(() => { box.style.height = `${content.offsetHeight}px`; draw() })
    resized.observe(content)
    return () => resized.disconnect()
  }, [opened])

  useEffect(() => {
    const l = live.current
    const open = (cell: HTMLElement) => {
      const rowEl = cell.closest<HTMLElement>('.row.brow')
      const x = rowEl ? rowOfEl.get(rowEl) : undefined
      const kind = cell.dataset.sd as PanelKind | undefined
      if (!x || !kind) return
      window.clearTimeout(l.shut)
      if (l.cell === cell) return
      window.clearTimeout(l.clear)
      l.cell?.classList.remove('sdk-on')
      cell.classList.add('sdk-on')
      const fresh = !l.shown
      l.shown = true; l.cell = cell
      const n = ++l.n
      setView((v) => ({ cur: { x, kind, cell, n }, prev: fresh ? null : v?.cur ?? null, fresh }))
      window.clearTimeout(l.swap)
      if (!fresh) l.swap = window.setTimeout(() => setView((w) => w?.prev ? { ...w, prev: null } : w), 180)
    }
    const removeSurface = addHoverSurface({
      selector: '[data-sd]',
      delay: DOCK_DELAY_MS,
      isOpen: () => l.shown,
      open: (cell) => open(cell),
      leave: () => { window.clearTimeout(l.shut); l.shut = window.setTimeout(hide, GRACE) },
      close: hide,
    })
    return () => {
      removeSurface()
      hide()
    }
  }, [])

  // navigating to another page closes it
  useEffect(() => { hide() }, [location.pathname, location.search])

  const ink = view ? resColor(view.cur.x.resonatorId) : undefined
  return (
    <div ref={ref} className="sdk" aria-hidden="true" style={ink ? { '--res': ink } as CSSProperties : undefined}>
      <svg className="sdk-ln"><path /></svg>
      <i className="sdk-tab" />
      <div className="sdk-p">
        <div className="sdk-sw">
          {view?.prev ? <div className="sdk-mv out" key={view.prev.n}><Content x={view.prev.x} kind={view.prev.kind} /></div> : null}
          {view ? <div className={`sdk-mv${view.prev ? ' nu' : ''}`} key={view.cur.n}><Content x={view.cur.x} kind={view.cur.kind} /></div> : null}
        </div>
      </div>
    </div>
  )
}
