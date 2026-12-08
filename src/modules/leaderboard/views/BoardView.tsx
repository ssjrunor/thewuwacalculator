/*
  Author: Runor Ewhro
  description: one board as a paged list with its score chart, filters, saved views and rank jumps.
*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type PointerEvent,
  type ReactNode, type RefObject } from 'react'
import { Image, Search, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import type { BoardResponse, ScenarioSummary } from '@/domain/leaderboard/api'
import { getAttributeIconSrc } from '@/domain/gameData/attributeDisplay'
import { queryClient } from '@/shared/lib/queryClient'
import { lbq } from '../api/queries'
import { errorText, noRuleset } from '../model/cardTrack'
import { boardQuery as query, NONE, PAGE, type Filter } from '../model/boardFilter'
import { boardFace, boardScene, grp, resAttr, resColor, resFace, resName, scaleStat, SERVERS, wpnOf } from '../model/format'
import { boardPinned, toggleBoardPin, usePins } from '../model/pins'
import { playerName, rankedOf } from '../model/players'
import { Ib, PinIb } from '../components/IconButtons'
import { Rule } from './ActivityView'
import { BoardList, type ListApi } from '../components/board/BoardList'
import { BuildHead, BuildRow, Region } from '../components/build/BuildRow'
import { useScope } from '../state/ctx'
import { SavedBoardFilters } from '../components/board/SavedBoardFilters'
import { clamp, eout, fromBoard, lerp, matesOf, plural, reduced, scroller, share, shareSpan, type Listed } from '../model/listed'
import { readyFor } from '../model/ready'
import { seeRows } from '../model/seen'
import { useOpen } from '../state/useOpen'
import { ownsUid } from '../chrome/chrome'
import { formatTruncCompact } from '@/shared/lib/number'
import { BallDial } from '../components/board/ballDial'
import { BALL, BALL_LINES, HEAD_H, RING, type Tick } from '../components/board/dial'
import { BoardStep } from '../components/board/BoardStep'
import { PinStrip } from '../components/board/PinStrip'
import { BoardBackdrop } from '../components/board/BoardBackdrop'
import { DialSwitch, foldDeg, sampleOfRows, spokeAt, StatRadar, statAxes, statText } from '../components/board/StatRadar'

const ang = (i: number, N: number) => (270 + i / N * 340) * Math.PI / 180
const polarAt = (i: number, N: number, r: number): [number, number] => [RING.cx + Math.cos(ang(i, N)) * r, RING.cy + Math.sin(ang(i, N)) * r]

// width in rem of a row of n wells (.lbs .wells: 3.4rem wells, 1rem apart); a ruleset has at most 5 teams and 5
// weapons per resonator
const wellsRem = (n: number) => Math.max(0, n * 4.4 - 1)
const WELLS = 5

const ENDS = ['x1', 'y1', 'x2', 'y2']

// the ring's score lines around the board's face, written straight to the DOM because hover updates them every frame;
// f folds them onto the spokes for the stats view
class RingDial {
  ticks: Tick[] = []
  G = 0
  F = 0
  fraf = 0
  hov = -1
  cache: number[][] = []
  raf = 0
  sc: HTMLElement
  tip: HTMLElement
  constructor(sc: HTMLElement, tip: HTMLElement) { this.sc = sc; this.tip = tip }

  tickXY(i: number) {
    const { cx, cy, r0, L } = RING
    const N = this.ticks.length, it = this.ticks[i], gi = eout(clamp(this.G * 1.7 - i / N * .7))
    const fi = this.F && eout(clamp(this.F * 1.2 - i / N * .2)), deg = 270 + i / N * 340
    const a = lerp(deg, foldDeg(deg), fi) * Math.PI / 180, l = (8 + it.v * L) * gi * (1 - fi), c = Math.cos(a), s = Math.sin(a)
    return [cx + c * r0, cy + s * r0, cx + c * (r0 + l), cy + s * (r0 + l)]
  }

  draw() {
    this.cache = this.ticks.map((_, i) => this.tickXY(i))
    this.sc.querySelectorAll('.t').forEach((ln, i) => this.cache[i]?.forEach((v, k) => ln.setAttribute(ENDS[k], v.toFixed(1))))
    if (this.hov >= 0) this.placeTip()
  }

  grow() {
    cancelAnimationFrame(this.raf)
    if (reduced()) { this.G = 1; this.draw(); return }
    const t0 = performance.now(), g0 = this.G
    const step = (t: number) => {
      this.G = lerp(g0, 1, eout(clamp((t - t0) / 950)))
      this.draw()
      if (this.G < 1) this.raf = requestAnimationFrame(step)
    }
    this.raf = requestAnimationFrame(step)
  }

  fold(to: 0 | 1) {
    cancelAnimationFrame(this.fraf)
    if (reduced()) { this.F = to; this.draw(); return }
    const t0 = performance.now(), f0 = this.F, ms = to ? 620 : 700
    const step = (t: number) => {
      this.F = lerp(f0, to, clamp((t - t0) / ms))
      this.draw()
      if (this.F !== to) this.fraf = requestAnimationFrame(step)
    }
    this.fraf = requestAnimationFrame(step)
  }

  hit(x: number, y: number): number {
    const N = this.ticks.length
    if (!N || this.F) return -1
    const { cx, cy, r0, L } = RING
    const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy)
    if (r < r0 - 14 || r > r0 + L + 40) return -1
    const a = ((Math.atan2(dy, dx) * 180 / Math.PI) - 270 + 720) % 360
    if (a > 346) return -1
    return clamp(Math.round(a / 340 * N), 0, N - 1)
  }

  placeTip() {
    const c = this.cache[this.hov]
    if (!c) return
    const w = this.tip.offsetWidth
    this.tip.style.transform = `translate(${(c[2] >= RING.cx ? c[2] + 14 : c[2] - 14 - w).toFixed(0)}px,${(c[3] - 16).toFixed(0)}px)`
  }
}


const SEQS: Array<[number | null, string]> = [[null, 'Any'], [0, 'S0'], [1, 'S1'], [2, 'S2'], [3, 'S3'], [4, 'S4'], [5, 'S5'], [6, 'S6']]
type Sort = 'rank' | 'cv' | 'stat' | 'er' | 'dmg' | 'score'
const SORT_BY: Record<Sort, (x: Listed) => number> = {
  rank: (x) => -x.rank, cv: (x) => x.stats?.critValue ?? -1, stat: (x) => x.stats?.[scaleStat(x.resonatorId)] ?? -1, er: (x) => x.stats?.energyRegen ?? -1,
  dmg: (x) => x.dpr ?? -1, score: (x) => x.score,
}
const teamName = (s: ScenarioSummary, rid: string) => matesOf(s.members, rid).map(resName).join(' + ')
const pct = (v: number) => `${formatTruncCompact(v, 1)}%`
// what the radar's outlines are
const LEGEND = <span className="k-sub gx-lg"><i className="gx-top" />top 10%<i className="gx-med" />median</span>
// the top % marks on the map line
const CUTS = [1, 5, 10, 25, 50]

// a find-field target: a rank ("#500"), the edge of a share ("10%", "top 10%") or the viewer's build ("me")
type Seek = { kind: 'rank' | 'share' | 'me'; rank: number; label: string }
function seekOf(q: string, n: number, mine: number | null): Seek | null {
  const s = q.trim().toLowerCase()
  if (!n) return null
  const r = /^#\s*(\d{1,7})$/.exec(s)
  if (r) { const rank = clamp(Number(r[1]), 1, n); return { kind: 'rank', rank, label: `Go to #${grp(rank)}, top ${share(rank, n)}%` } }
  const p = /^(?:top\s*)?(\d{1,3}(?:\.\d{1,3})?)\s*%$/.exec(s)
  if (p && Number(p[1]) > 0 && Number(p[1]) <= 100) {
    // the last build inside that share
    const rank = clamp(Math.floor(n * Number(p[1]) / 100 + 1e-9), 1, n)
    return { kind: 'share', rank, label: `Go to the edge of the top ${p[1]}%, #${grp(rank)}` }
  }
  if ((s === 'me' || s === 'you') && mine) return { kind: 'me', rank: mine, label: `Go to your build, top ${share(mine, n)}%` }
  return null
}

// a board the viewer is about to step to
const warm = (resonatorId: string) => void readyFor({ page: 'board', resonatorId })

// the board's loaded pages for one filter set, each read through its own query key (lbq.board). a new revision
// (gen: the first page refetched after an invalidation or the minute refetch) moves the pages to stale, shown until
// new copies load; a page requested under an older revision still lands as stale and is refetched
interface Pages { key: string; gen: number; total: number | null; pages: Map<number, Listed[]>; stale: Map<number, Listed[]>; asked: Map<number, number> }
const fresh = (key: string): Pages => ({ key, gen: 0, total: null, pages: new Map(), stale: new Map(), asked: new Map() })

// a new list seeded with the cached first page (stored from the last visit or fetched earlier) as stale rows
function withKept(pages: Pages, rid: string, filter: Filter): Pages {
  const kept = queryClient.getQueryData(lbq.board(query(rid, filter, 0)).queryKey)
  if (kept) {
    pages.stale.set(0, kept.rows.map((row) => fromBoard(rid, kept.total, row)))
    pages.total = kept.total
  }
  return pages
}

// what the pointer is over on the dial: a line (hov) or, in the stats view, a spoke. kept out of the board's own
// state, so a pointer move redraws only the leaves that name it (the tip, the hovered line, the spoke's readout and
// the radar) and not the board, its tools and its list
interface DialPoint { hov: number; spoke: number }
const NOWHERE: DialPoint = { hov: -1, spoke: -1 }
function dialStore() {
  let point = NOWHERE
  const listeners = new Set<() => void>()
  return {
    get: () => point,
    set(next: Partial<DialPoint>) {
      const merged = { ...point, ...next }
      if (merged.hov === point.hov && merged.spoke === point.spoke) return
      point = merged
      listeners.forEach((fn) => fn())
    },
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
  }
}
type Dial = ReturnType<typeof dialStore>
type StatAxes = NonNullable<ReturnType<typeof statAxes>>
const useDial = (dial: Dial) => useSyncExternalStore(dial.subscribe, dial.get)

// the tip naming the hovered line; once drawn, the dial places it (onShown)
function DialTip({ dial, ticks, filtered, T, tipRef, onShown }: { dial: Dial; ticks: Tick[]; filtered: boolean; T: number
  tipRef: RefObject<HTMLDivElement | null>; onShown: () => void }) {
  const { hov, spoke } = useDial(dial)
  const ht = ticks[hov]
  useLayoutEffect(() => { onShown() }, [hov, spoke, ht, onShown])
  return (
    <div className={`tip${ht ? ' on' : ''}`} ref={tipRef}>
      {ht ? <>
        {!filtered && T ? <span className="shr">{share(ht.rank, T)}%</span> : null}
        {ht.row
          ? <><span className="k-n">#{grp(ht.row.rank)}</span><Region region={ht.row.region} />{playerName(ht.row)}<b className="k-b">{pct(ht.row.score)}</b>{ht.row.dpr != null ? <em>{grp(ht.row.dpr)} DPR</em> : null}</>
          : <><span className="k-n">#{grp(ht.rank)}</span><em>build score {pct(ht.score)}</em></>}
      </> : null}
    </div>
  )
}

// the ring's score lines, the hovered one lit
function RingLines({ dial, ticks }: { dial: Dial; ticks: Tick[] }) {
  const { hov } = useDial(dial)
  return <>{ticks.map((t, i) => <line key={i} className={`t ${t.cls}${i === hov ? ' hov' : ''}`} />)}</>
}

// the radar, its hovered spoke lit in the stats view
function DialRadar({ dial, axes, flip, ball }: { dial: Dial; axes: StatAxes; flip: boolean; ball: boolean }) {
  const { spoke } = useDial(dial)
  return <StatRadar axes={axes} axis={flip ? spoke : -1} shape={ball ? BALL : RING} ball={ball} />
}

// the ball's own hint that it opens the picture, hidden while a line is hovered
function LensHint({ dial, ticks }: { dial: Dial; ticks: Tick[] }) {
  const { hov } = useDial(dial)
  return ticks[hov] ? null : <i className="lns-h m cx" title="View the picture (A)" style={{ left: BALL.cx, top: BALL.cy - BALL.r, width: BALL.r * 2, height: BALL.r * 2 }} />
}

// where the hovered spoke's stat shows: under the ball, or in the ring's middle
function SpokeSay({ dial, axes }: { dial: Dial; axes: StatAxes }) {
  const { spoke } = useDial(dial)
  return axes[spoke] ? <span className="k-sub"><em>{statText(axes[spoke], axes[spoke].med)}</em>{axes[spoke].name} median</span> : LEGEND
}
function RingCore({ dial, axes, flip, listN, onFlip, children }: { dial: Dial; axes: StatAxes | null; flip: boolean; listN: number
  onFlip: (stats: boolean) => void; children: ReactNode }) {
  const { spoke } = useDial(dial)
  const on = flip && axes ? axes[spoke] : undefined
  return (
    <div className={`core m cx${on ? ' gx-ax' : ''}`} style={{ left: RING.cx, top: 256 }}>
      {flip && axes
        ? on
          // a hovered spoke shows its median build's value in the count's place
          ? <><div className="k-fig m-fig">{statText(on, on.med)}</div><span className="k-sub">{on.name} median</span></>
          : <><div className="k-fig m-fig">{grp(listN)}</div>{LEGEND}</>
        : children}
      {axes ? <DialSwitch stats={flip} onChange={onFlip} /> : null}
    </div>
  )
}

// one board after another: the page stays and the next board turns up on it, with its own filters and list
export function BoardView({ resonatorId: rid }: { resonatorId: string }) {
  const { mine, live, me, leaving } = useScope()
  // the side the board was stepped to from
  const by = (useLocation().state as { by?: number } | null)?.by ?? 1
  const pins = usePins()
  const stats = useQuery(lbq.boardStats(rid)).data ?? null
  const [filter, setFilter] = useState<Filter>(NONE)
  const [error, setError] = useState<unknown>(null)
  const [sort, setSort] = useState<Sort>('score')
  const [q, setQ] = useState('')
  const [open, setOpen, toggle] = useOpen()
  const [dial] = useState(dialStore)
  // the dial shows builds by score, or (S) what they're built like; in stats the pointer finds a spoke
  const [statView, setStatView] = useState(false)
  const [flash, setFlash] = useState<number | null>(null)
  // the board's picture, shown in the ball and opening over the whole head; a board without one, or whose picture
  // cannot be drawn, has the ring around its face
  const [broken, setBroken] = useState(false)
  const scene = broken ? null : boardScene(rid)
  const [viewing, setViewing] = useState(false)
  const [ver, setVer] = useState(0)

  const scRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const stkRef = useRef<HTMLDivElement>(null)
  const lineRef = useRef<HTMLDivElement>(null)
  const ring = useRef<RingDial | null>(null)
  const ball = useRef<BallDial | null>(null)
  const list = useRef<ListApi | null>(null)
  const range = useRef<[number, number]>([1, 1])
  const winRef = useRef<HTMLElement>(null)
  const meRef = useRef<HTMLElement>(null)
  const toolRead = useRef<HTMLSpanElement>(null)
  // the pinned strip follows the rows in view
  const followPins = useRef<((first: number, last: number) => void) | null>(null)

  const filtered = Boolean(filter.team || filter.weapon || filter.region || filter.sequence != null)
  const key = JSON.stringify([rid, filter])
  // the first page stored from the last visit shows until the board responds
  const [d, setPages] = useState(() => withKept(fresh(key), rid, filter))
  const data = useRef(d)
  useLayoutEffect(() => { data.current = d }, [d])
  // the next board starts over, all but the dial's side
  const [seat, setSeat] = useState(rid)
  if (seat !== rid) {
    setSeat(rid)
    setFilter(NONE); setError(null); setSort('score'); setQ(''); dial.set(NOWHERE); setFlash(null)
    setBroken(false); setViewing(false)
    setPages(withKept(fresh(JSON.stringify([rid, NONE])), rid, NONE))
  }
  // the first page for these filters, refetched each minute in view; each new response is a new revision
  const rev = useQuery(lbq.board(query(rid, filter, 0))).dataUpdatedAt

  // load the pages covering rows first to last that are not loaded or asked for
  const need = useCallback((first: number, last: number) => {
    const d = data.current
    for (let pg = Math.max(0, Math.floor(first / PAGE)); pg <= Math.floor(Math.max(first, last) / PAGE); pg++) {
      if (d.pages.has(pg) || d.asked.get(pg) === d.gen || (d.total != null && pg * PAGE >= d.total && pg > 0)) continue
      const gen = d.gen
      d.asked.set(pg, gen)
      queryClient.fetchQuery(lbq.board(query(rid, filter, pg * PAGE))).then((value: BoardResponse) => {
        if (data.current !== d) return
        const rows = value.rows.map((row) => fromBoard(rid, value.total, row))
        if (d.asked.get(pg) === gen) d.asked.delete(pg)
        if (gen === d.gen) { d.pages.set(pg, rows); d.stale.delete(pg); d.total = value.total } else d.stale.set(pg, rows)
        seeRows(rows)
        setError(null)
        setPages(d)
        setVer((v) => v + 1)
      }, (e: unknown) => { if (data.current === d) { if (d.asked.get(pg) === gen) d.asked.delete(pg); setError(e); setPages(d); setVer((v) => v + 1) } })
    }
  }, [rid, filter])

  // new filters reset the list; a new revision refetches the pages in view while the old rows stay visible
  const seen = useRef({ key, rev })
  useEffect(() => {
    const was = seen.current
    seen.current = { key, rev }
    const d = data.current
    if (d.key !== key) {
      data.current = withKept(fresh(key), rid, filter)
      // with no loaded pages, the last filters' rows stay until need brings the first page
      if (data.current.total != null) setPages(data.current)
    }
    else if (was.key === key && was.rev !== rev) { for (const [pg, rows] of d.pages) d.stale.set(pg, rows); d.pages.clear(); d.gen++ }
    setVer((v) => v + 1)
    const [a, b] = range.current
    need(0, 0)
    if (data.current.total != null) need(a - 1, b - 1)
    // rid and filter change with need, and filter with key
  }, [key, rev, need, rid, filter])

  const rowAt = useCallback((i: number): Listed | null => {
    const pg = Math.floor(i / PAGE)
    return (d.pages.get(pg) ?? d.stale.get(pg))?.[i % PAGE] ?? null
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver names a page landing.
  }, [ver, d])
  const loaded = useMemo(() => {
    const out: Listed[] = []
    for (const pg of [...new Set([...d.pages.keys(), ...d.stale.keys()])].sort((a, b) => a - b)) out.push(...(d.pages.get(pg) ?? d.stale.get(pg) ?? []))
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ver names a page landing.
  }, [ver, d])
  const n = d.total ?? 0

  const scen = useMemo(() => (live?.scenarios ?? []).filter((s) => s.resonatorId === rid).sort((a, b) => a.teamRank - b.teamRank), [live, rid])
  const teams = useMemo(() => {
    const seenTeams = new Map<string, ScenarioSummary>()
    for (const s of scen) if (!seenTeams.has(s.teamKey)) seenTeams.set(s.teamKey, s)
    return [...seenTeams.values()].slice(0, WELLS)
  }, [scen])
  const weapons = useMemo(() => [...new Set(scen.map((s) => s.weaponId))].slice(0, WELLS), [scen])

  // each well's build count for every team and weapon in one response; wells with none are dimmed and disabled
  const countsRead = useQuery(lbq.boardCounts(rid))
  const counts = useMemo<Record<string, number>>(() => {
    const r = countsRead.data
    if (!r || countsRead.isError) return {}
    return Object.fromEntries([...teams.map((t) => ['t:' + t.teamKey, r.teams[t.teamKey] ?? 0] as const),
      ...weapons.map((w) => ['w:' + w, r.weapons[w] ?? 0] as const)])
  }, [countsRead.data, countsRead.isError, teams, weapons])

  const T = stats?.total ?? (filtered ? 0 : n)
  const scores = useMemo(() => stats?.field ?? [], [stats])
  // the scores that get a line, as places in the board's: all of them, or as many as stand apart on the ball's ring
  const drawnAt = useMemo(() => {
    const n = scores.length, most = scene ? Math.min(n, BALL_LINES) : n
    return Array.from({ length: most }, (_, i) => most === n ? i : Math.round(i * (n - 1) / (most - 1)))
  }, [scores, scene])
  const field = useMemo(() => drawnAt.map((at) => scores[at]), [drawnAt, scores])
  const N = field.length
  const hi = field[0] ?? 0, lo = field[N - 1] ?? 0
  const posOf = useCallback((i: number) => {
    const at = drawnAt[i] ?? i, n = scores.length
    return n === T || n < 2 ? at : Math.round(at * (T - 1) / (n - 1))
  }, [drawnAt, scores, T])
  // the line a score would stand at: the first one at or below it
  const tickOf = useCallback((score: number) => {
    let a = 0, b = N - 1
    while (a < b) { const m = (a + b) >> 1; if (field[m] <= score + 1e-6) b = m; else a = m + 1 }
    return a
  }, [field, N])

  const myBuild = rankedOf(mine).find((b) => b.resonatorId === rid) ?? null
  // the viewer's position on this list: the board rank, or, when filtered, their loaded row's rank
  const myRank = !filtered ? myBuild?.rank ?? null : loaded.find((x) => ownsUid(me, x.uid))?.rank ?? null
  const seek = seekOf(q, n, myRank)
  const term = seek ? '' : q.trim().toLowerCase().replace(/\s/g, '')
  // the list is the whole board in its order; sorting by another column or filtering by name lists the loaded rows
  const whole = (sort === 'score' || sort === 'rank') && !term
  const picked = useMemo(() => whole ? [] : loaded.filter((x) => !term || (x.name ?? '').toLowerCase().replace(/\s/g, '').includes(term) || (x.uid ?? '').includes(term))
    .sort((a, b) => SORT_BY[sort](b) - SORT_BY[sort](a)), [whole, loaded, term, sort])

  // the radar follows the list: the server's sample of the filtered board while the list is the board in its order,
  // the shown rows themselves while it lists loaded rows (a name search, another sort)
  const sampled = useQuery(lbq.boardSample({ resonatorId: rid, team: filter.team ?? undefined, weapon: filter.weapon ?? undefined,
    region: filter.region ?? undefined, sequence: filter.sequence ?? undefined })).data
  const shown = useMemo(() => whole ? null : sampleOfRows(picked), [whole, picked])
  const listN = shown ? shown.at.length : sampled?.total ?? 0
  const axes = useMemo(() => statAxes(shown ?? sampled?.sample, rid, listN), [shown, sampled, rid, listN])
  const flip = Boolean(statView && axes)

  const myTick = myBuild && N ? tickOf(myBuild.score) : -1
  const lit = useMemo(() => filtered || term ? new Set((term ? picked : loaded).map((x) => tickOf(x.score))) : null, [filtered, term, picked, loaded, tickOf])

  const ticks = useMemo<Tick[]>(() => field.map((score, i) => {
    const pos = posOf(i), row = filtered ? null : rowAt(pos)
    const v = (score - lo) / (hi - lo || 1)
    const cls = [i === myTick ? 'me' : '', pos < 3 ? 'top' : '', lit && !lit.has(i) ? 'dim' : ''].filter(Boolean).join(' ')
    return { v, cls, row, rank: row?.rank ?? pos + 1, score }
  }), [field, posOf, lo, hi, myTick, lit, filtered, rowAt])

  const top3 = (whole ? [0, 1, 2].map(rowAt) : picked.slice(0, 3)).filter((x): x is Listed => x != null)
  const tags = top3.map((x, k) => {
    const i = tickOf(x.score), ty = 58 + k * 54
    const [ex, ey] = polarAt(i, N || 1, RING.r0 + 8 + (ticks[i]?.v ?? 0) * RING.L + 4)
    return { x, i, ty, d: `M${ex.toFixed(1)},${ey.toFixed(1)} L848,${ty} H888` }
  })
  const marks = (N >= 12 ? [[Math.ceil(N * .01), 'Top 1%'], [Math.ceil(N * .25), 'Top 25%']] as Array<[number, string]> : [])
    .concat(N >= 3 ? [[Math.round(N / 2), 'Median'], [N - 1, 'Lowest']] : [])

  // the map line and readouts follow the rows in view, written straight to the DOM on every scroll
  const paint = useCallback(() => {
    // first and last list positions in view; tied builds share a rank, so the readout uses the rows' ranks
    const [a, b] = range.current
    const ra = rowAt(a - 1)?.rank ?? a, rb = rowAt(b - 1)?.rank ?? b
    const say = n ? shareSpan(ra, rb, n) : ''
    if (toolRead.current) toolRead.current.innerHTML = whole && n ? `<span class="shr">${say}</span>#${grp(ra)}–${grp(rb)} of ${grp(n)}` : `${grp(picked.length)} shown`
    // the line is the list as it stands: its first place at the left edge, its last at the right
    const at = (r: number) => `${(clamp((r - 1) / Math.max(1, n - 1)) * 100).toFixed(3)}%`
    const w = winRef.current
    if (w) {
      w.style.display = whole && n ? '' : 'none'
      w.style.left = at(a)
      w.style.width = `${(clamp((b - a) / Math.max(1, n - 1)) * 100).toFixed(3)}%`
    }
    const mr = myBuild && !filtered ? myBuild.rank : null
    if (meRef.current) { meRef.current.style.display = mr == null ? 'none' : ''; if (mr != null) meRef.current.style.left = at(mr) }
    lineRef.current?.querySelectorAll<HTMLElement>('.bline-pc').forEach((el) => {
      const r = Number(el.dataset.r)
      el.style.left = at(r)
      el.classList.toggle('in', a <= r && a > Number(el.dataset.from))
    })
  }, [n, whole, picked.length, myBuild, filtered, rowAt])
  const onRange = useCallback((a: number, b: number) => { range.current = [a, b]; paint(); followPins.current?.(a, b) }, [paint])
  const bindList = useCallback((api: ListApi) => { list.current = api }, [])

  // the dial: created once, then fed on every render
  const hasScene = scene != null
  const fail = useCallback(() => { setBroken(true); setViewing(false) }, [])
  useLayoutEffect(() => {
    if (!scRef.current || !headRef.current || !tipRef.current) return
    if (hasScene) {
      const d = ball.current = new BallDial(headRef.current, tipRef.current, fail)
      return () => { d.dispose(); ball.current = null }
    }
    const d = ring.current = new RingDial(scRef.current, tipRef.current)
    return () => { cancelAnimationFrame(d.raf); cancelAnimationFrame(d.fraf); ring.current = null }
  }, [hasScene, fail])
  const view = useCallback((on: boolean) => {
    setViewing(on)
    dial.set(NOWHERE)
    if (on) scroller()?.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' })
  }, [dial])

  // what the dial is fed besides the pointer, kept for the pointer's own updates (placeDial)
  const fed = useRef({ ticks, flip, filtered, feed: null as Omit<Parameters<BallDial['feed']>[0], 'hov' | 'spoke'> | null })
  useLayoutEffect(() => {
    const d = ring.current
    if (d) {
      const grew = d.ticks.length !== ticks.length
      d.ticks = ticks
      if (grew) { d.G = 0; d.grow() } else d.draw()
    }
    fed.current = { ticks, flip, filtered, feed: scene ? { id: rid, scene, by, ticks, axes, stats: flip, open: viewing } : null }
    const p = dial.get()
    if (fed.current.feed) ball.current?.feed({ ...fed.current.feed, hov: p.hov, spoke: flip ? p.spoke : -1 })
    paint()
  })
  // the pointer moved over the dial and the tip has drawn: the ring or ball places it and lights the line
  const placeDial = useCallback(() => {
    const p = dial.get(), f = fed.current, d = ring.current
    if (d) { d.hov = p.hov; if (p.hov >= 0) d.placeTip() }
    if (f.feed) ball.current?.feed({ ...f.feed, hov: p.hov, spoke: f.flip ? p.spoke : -1 })
    if (headRef.current) headRef.current.style.cursor = f.ticks[p.hov] && !f.filtered && !f.flip ? 'pointer' : ''
  }, [dial])

  useEffect(() => {
    ring.current?.fold(flip ? 1 : 0)
  }, [flip])
  // what's under the pointer is gone when the dial turns or the list changes
  useEffect(() => { dial.set(NOWHERE) }, [dial, flip, key])

  // the head scrolls away with the page; once the Builds bar sticks under the band it shows the board's name and the
  // map line
  useEffect(() => {
    const s = scroller(), el = stkRef.current
    if (!s || !el) return
    let frame = 0
    const check = () => {
      frame = 0
      const band = document.querySelector<HTMLElement>('.lbs .chb')?.offsetHeight ?? 0
      el.classList.toggle('in', s.scrollTop > 0 && el.getBoundingClientRect().top - s.getBoundingClientRect().top <= band + .5)
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(check) }
    s.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    check()
    return () => { cancelAnimationFrame(frame); s.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll) }
  }, [])

  // how deep the band and the stuck Builds bar reach over the list
  const cover = useCallback(() => (document.querySelector<HTMLElement>('.lbs .chb')?.offsetHeight ?? 0) + (stkRef.current?.offsetHeight ?? 0), [])

  // a jump requested while the list shows loaded rows sorted or found by name waits for the whole list to render
  const later = useRef<{ rank: number; open?: string } | null>(null)
  const jumpTo = useCallback((rank: number, how: { instant?: boolean; open?: string } = {}) => {
    if (!n) return
    const r = clamp(Math.round(rank), 1, n)
    if (!whole) { later.current = { rank: r, open: how.open }; setSort('score'); setQ(''); return }
    const s = scroller(), api = list.current
    if (!s || !api) return
    const y = api.top() + api.off(r - 1) - cover() - 4
    const far = Math.abs(y - s.scrollTop) > 5000
    s.scrollTo({ top: Math.max(0, y), behavior: how.instant || far || reduced() ? 'auto' : 'smooth' })
    setFlash(r)
    if (how.open) setOpen(how.open)
  }, [n, whole, cover, setOpen])
  // a pinned chip goes to its build's row
  const goPin = useCallback((rank: number) => jumpTo(rank), [jumpTo])
  const hereId = myBuild?.buildId ?? null, hereRank = myBuild?.rank ?? null, hereScore = myBuild?.score ?? null, myName = mine?.name ?? null
  const mineHere = useMemo(() => hereId && hereRank != null && hereScore != null ? { buildId: hereId, rank: hereRank, score: hereScore, name: myName } : null,
    [hereId, hereRank, hereScore, myName])
  useEffect(() => { if (whole && later.current) { const j = later.current; later.current = null; requestAnimationFrame(() => jumpTo(j.rank, { open: j.open })) } }, [whole, jumpTo])
  useEffect(() => { if (flash == null) return; const t = window.setTimeout(() => setFlash(null), 1700); return () => window.clearTimeout(t) }, [flash])

  // arriving at a ?build= link: find its row among the first pages, bring it into the list, and useOpen lays it under
  // the bars
  const arrival = useRef(open)
  const arrived = useRef(rid)
  useEffect(() => {
    if (arrived.current !== rid) { arrived.current = rid; arrival.current = open; range.current = [1, 1]; later.current = null }
    const id = arrival.current
    if (!id || !n) return
    const at = loaded.find((x) => x.buildId === id)
    if (at) { arrival.current = null; jumpTo(at.rank, { instant: true }); return }
    const next = Math.ceil(loaded.length / PAGE)
    if (next < 10 && next * PAGE < n) need(next * PAGE, next * PAGE); else arrival.current = null
    // a build opened by hand is no arrival: open is read as the board changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rid, loaded, n, need, jumpTo])

  // keys: 1-5 pick a team, Q W E R T a weapon; G the top, shift G the bottom, Y the viewer's build, J and K a row
  // down and up; A the picture
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || (event.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]')) return
      if (scene && event.key.toLowerCase() === 'a') { view(!viewing); return }
      if (viewing) { if (event.key === 'Escape') view(false); return }
      const t = '12345'.indexOf(event.key), w = 'qwert'.indexOf(event.key.toLowerCase())
      if (t >= 0 && teams[t] && counts['t:' + teams[t].teamKey]) setFilter((f) => ({ ...f, team: f.team === teams[t].teamKey ? null : teams[t].teamKey }))
      if (w >= 0 && weapons[w] && counts['w:' + weapons[w]]) setFilter((f) => ({ ...f, weapon: f.weapon === weapons[w] ? null : weapons[w] }))
      const [a] = range.current
      if (event.key === 'g') jumpTo(1)
      else if (event.key === 'G') jumpTo(n)
      else if (event.key === 'y' && myRank) jumpTo(myRank)
      else if (event.key === 'j') jumpTo(a + 1, { instant: true })
      else if (event.key === 'k') jumpTo(a - 1, { instant: true })
      else if (event.key.toLowerCase() === 's' && axes) setStatView((v) => !v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [teams, weapons, counts, jumpTo, n, myRank, axes, scene, viewing, view])

  // the dial: hover names a build, and a click goes to it and opens it. a top three tag lights its own line
  const point = (event: MouseEvent<HTMLDivElement>): [number, number] => {
    const r = event.currentTarget.getBoundingClientRect()
    return [event.clientX - r.left, event.clientY - r.top]
  }
  const lineAt = (event: MouseEvent<HTMLDivElement>) => {
    const button = (event.target as HTMLElement).closest('button')
    if (scene && button) return Number(button.dataset.tick ?? -1)
    return (scene ? ball.current : ring.current)?.hit(...point(event)) ?? -1
  }
  const move = (event: MouseEvent<HTMLDivElement>) => {
    if (viewing) return
    const [x, y] = point(event)
    ball.current?.aim(x - BALL.cx, y - BALL.cy)
    if (flip) dial.set({ spoke: ball.current ? ball.current.spokeAt(x, y) : spokeAt(x, y, RING) })
    else dial.set({ hov: lineAt(event) })
  }
  const leave = () => { ball.current?.aim(0, 0); dial.set(NOWHERE) }
  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (viewing) { view(false); return }
    const i = lineAt(event), [x, y] = point(event)
    if (i >= 0) { if (!filtered) jumpTo(posOf(i) + 1, { open: ticks[i]?.row?.buildId }) }
    else if (scene && !flip && Math.hypot(x - BALL.cx, y - BALL.cy) < BALL.r) view(true)
  }

  // the map line under the stuck bar: a press or drag moves the list there; near a share mark it lands on its edge
  const dragging = useRef(false)
  const lineGo = (event: PointerEvent<HTMLDivElement>) => {
    const el = lineRef.current
    if (!el || !n) return
    const box = el.getBoundingClientRect(), x = clamp((event.clientX - box.left) / Math.max(1, box.width))
    const mark = [...el.querySelectorAll<HTMLElement>('.bline-pc')].find((m) => Math.abs(m.getBoundingClientRect().left - event.clientX) <= 4)
    jumpTo(mark ? Number(mark.dataset.r) : 1 + x * (n - 1), { instant: true })
  }
  const set = (patch: Partial<Filter>) => { setFilter((f) => ({ ...f, ...patch })); setOpen(null) }
  const clear = () => { setFilter(NONE); setQ(''); setOpen(null) }
  const bar = useCallback((score: number) => ((score - lo) / (hi - lo || 1)) * 100, [lo, hi])
  const pinned = boardPinned(pins, rid)
  const rim = RING.r0 + RING.L
  const attr = resAttr(rid)
  const team = teams.find((t) => t.teamKey === filter.team) ?? scen.find((s) => s.teamKey === filter.team)
  const wpn = filter.weapon ? wpnOf(filter.weapon) ?? { name: filter.weapon, icon: '' } : null
  const empty = d.total === 0

  return (
    <main className={`lpage tint turns${leaving ? ' leaving' : ''}`} style={{ '--res': resColor(rid) } as CSSProperties}>
      <div className="sc" ref={scRef}>
        <div ref={headRef} className={`sc-dial${scene ? ' lens' : ''}${viewing ? ' view' : ''}${flip ? ' gf-on' : ''}`} onMouseMove={move} onMouseLeave={leave}
          onClick={click}>
          {scene ? <>
            <BoardBackdrop scene={scene} open={viewing} onError={fail} />
            <div className="ball" aria-hidden />
          </> : null}
          <div className="hud" inert={viewing}>
            <svg className="dg" viewBox={`0 0 1168 ${HEAD_H}`} aria-hidden>
              <g>
                {scene ? null : <>
                  <circle className="gd" cx={RING.cx} cy={RING.cy} r={RING.r0 - 10} />
                  <circle className="gd d" cx={RING.cx} cy={RING.cy} r={rim + 12} />
                </>}
                {marks.map(([i, label]) => {
                  // BallDial places its marks and leaders at the feet and tips of their lines
                  if (scene) return <g key={label} className="ball-m" data-i={Math.min(i, N - 1)}><line className="ld" y1={5} y2={12} /><text className="lb" y={24} textAnchor="middle">{label}</text></g>
                  const [x1, y1] = polarAt(i, N, rim + 14), [x2, y2] = polarAt(i, N, rim + 22), [tx, ty] = polarAt(i, N, rim + 32)
                  return <g key={label}><line className="ld" x1={x1} y1={y1} x2={x2} y2={y2} />
                    <text className="lb" x={tx} y={ty + 3} textAnchor={tx > RING.cx + 20 ? 'start' : tx < RING.cx - 20 ? 'end' : 'middle'}>{label}</text></g>
                })}
                {tags.map((t) => {
                  const cls = `ld${ownsUid(me, t.x.uid) ? ' me' : ''}`
                  return scene ? <g key={t.x.buildId}><path className={`${cls} ball-m`} data-i={t.i} data-y={t.ty} /></g> : <path key={t.x.buildId} className={cls} d={t.d} />
                })}
              </g>
              {scene ? null : <RingLines dial={dial} ticks={ticks} />}
              {axes ? <DialRadar dial={dial} axes={axes} flip={flip} ball={Boolean(scene)} /> : null}
            </svg>

            <BoardStep rid={rid} off={viewing} warm={warm} />
            <div className="h-rule" style={{ top: 22 }}><Rule word="Board" /></div>
            <h1 className={`m-title m${resName(rid).length > 15 ? ' long' : ''}`} style={{ top: 46 }}>{resName(rid)}</h1>
            <div className="m-read m" style={{ top: 104 }}>
              <img className="gl" style={{ width: '.85rem', height: '.85rem' }} src={getAttributeIconSrc(attr) ?? ''} alt="" />
              <span className="k-read" style={{ textTransform: 'capitalize' }}>{attr} · {plural(T, 'build')}</span>
            </div>

            {teams.length ? <div className="h-rule" style={{ top: 150, width: `${Math.max(17, wellsRem(teams.length))}rem` }}><Rule word="Team" /></div> : null}
            <div className="wells m" style={{ top: 172 }}>
              {teams.map((t, i) => {
                const c = counts['t:' + t.teamKey] ?? 0
                return (
                  <button key={t.teamKey} className={c ? '' : 'none'} disabled={!c} title={c ? teamName(t, rid) : `${teamName(t, rid)}: no builds`} aria-pressed={filter.team === t.teamKey}
                    onClick={(event) => { event.stopPropagation(); set({ team: filter.team === t.teamKey ? null : t.teamKey }) }}>
                    <span className={`k-well pair${filter.team === t.teamKey ? ' on' : ''}`}>
                      {matesOf(t.members, rid).map((id) => <img key={id} src={resFace(id)} alt="" />)}<span className="k-key">{i + 1}</span>
                    </span>
                  </button>
                )
              })}
            </div>
            {weapons.length ? <div className="h-rule" style={{ top: 258, width: `${Math.max(17, wellsRem(weapons.length))}rem` }}><Rule word="Weapon" /></div> : null}
            <div className="wells m" style={{ top: 280 }}>
              {weapons.map((id, i) => {
                const c = counts['w:' + id] ?? 0, w = wpnOf(id)
                return (
                  <button key={id} className={c ? '' : 'none'} disabled={!c} title={c ? w?.name ?? id : `${w?.name ?? id}: no builds`} aria-pressed={filter.weapon === id}
                    onClick={(event) => { event.stopPropagation(); set({ weapon: filter.weapon === id ? null : id }) }}>
                    <span className={`k-well${filter.weapon === id ? ' on' : ''}`}>
                      {w?.icon ? <img className="wi" src={w.icon} alt={w.name} /> : null}<span className="k-key">{'QWERT'[i]}</span>
                    </span>
                  </button>
                )
              })}
            </div>
            {scene ? <>
              {/* the ball has no room for words: the switch stands under it, and what the stats are under that */}
              {viewing || flip ? null : <LensHint dial={dial} ticks={ticks} />}
              {axes ? <div className="core m cx" style={{ left: BALL.cx, top: 434 }}><DialSwitch stats={flip} onChange={setStatView} /></div> : null}
              {flip && axes ? <div className="lns-say m cx" style={{ left: BALL.cx, top: 473 }}>
                <SpokeSay dial={dial} axes={axes} />
              </div> : null}
            </> : <>
              <img className="m-face m cx" src={boardFace(rid)} alt="" style={{ left: RING.cx, top: 170 }} />
              <RingCore dial={dial} axes={axes} flip={flip} listN={listN} onFlip={setStatView}>
                {myBuild
                  ? <><div className="k-fig m-fig">{share(myBuild.rank, Math.max(T, myBuild.total))}<span className="pc">%</span></div><span className="k-sub">your build <em>#{grp(myBuild.rank)}</em></span></>
                  : <><div className="k-fig m-fig">{grp(T)}</div><span className="k-sub">builds</span></>}
              </RingCore>
            </>}

            {tags.map((t, k) => {
              const you = ownsUid(me, t.x.uid)
              return (
                <button key={k} data-tick={t.i} className={`tag${you ? ' me' : ''}`} style={{ left: 888, top: t.ty - 21.6 }} onClick={(event) => { event.stopPropagation(); jumpTo(t.x.rank, { open: t.x.buildId }) }}>
                  <span className="rk">{String(t.x.rank).padStart(2, '0')}</span>
                  <span className="nm"><Region region={t.x.region} />{playerName(t.x)}{you ? <span className="k-you" style={{ marginLeft: 0 }}>you</span> : null}</span>
                  <span className="k-b">{pct(t.x.score)}</span>
                </button>
              )
            })}
            {N ? <>
              <div className="note" style={{ left: 888, top: 228 }}>Top score<b>{pct(hi)}</b></div>
              <div className="note" style={{ left: 1040, top: 228 }}>Median score<b>{pct(scores[Math.max(0, Math.round(scores.length / 2) - 1)])}</b></div>
            </> : null}
            <div className="note" style={{ left: 888, top: 286 }}>{filtered ? 'Builds shown' : 'Builds'}<b>{filtered && d.total != null ? `${grp(d.total)} of ${grp(T)}` : grp(T)}</b></div>
            {scene && myBuild ? <div className="note" style={{ left: 1040, top: 286 }}>Your build<b>{share(myBuild.rank, Math.max(T, myBuild.total))}% #{grp(myBuild.rank)}</b></div> : null}
            <div className="acts" style={{ position: 'absolute', left: 888, top: 352 }}>
              {scene ? <Ib icon={Image} label="View the picture" onClick={() => view(true)} /> : null}
              <PinIb on={pinned} what="board" onClick={() => toggleBoardPin(rid)} />
            </div>
          </div>
          {viewing ? <div className="lns-x"><Ib icon={X} label="Back to the board" onClick={() => view(false)} /></div> : null}
        </div>

        <DialTip dial={dial} ticks={ticks} filtered={filtered} T={T} tipRef={tipRef} onShown={placeDial} />

        <SavedBoardFilters rid={rid} filter={filter} apply={(f) => { setFilter(f); setOpen(null) }} />
      </div>

      <div className="stk" ref={stkRef}>
        <div className="sc-tools">
          <span className="hand" aria-hidden><img src={boardFace(rid)} alt="" /><b>{resName(rid)}</b></span>
          <h2 className="k-ttl">Builds</h2><span className="k-read" ref={toolRead} />
          {whole && !team && !wpn ? <div className="bkeys" aria-hidden><span><kbd>G</kbd>top</span>{myRank ? <span><kbd>Y</kbd>you</span> : null}<span><kbd>J</kbd><kbd>K</kbd>rows</span></div> : null}
          {team ? <span className="chip tm" title={teamName(team, rid)} aria-label={`Team: ${teamName(team, rid)}`}>
            {matesOf(team.members, rid).map((id) => <img key={id} src={resFace(id)} alt="" />)}<i role="button" aria-label="Any team" onClick={() => set({ team: null })}>×</i></span> : null}
          {wpn ? <span className="chip tm" title={wpn.name} aria-label={`Weapon: ${wpn.name}`}>
            {wpn.icon ? <img src={wpn.icon} alt="" /> : <b>{wpn.name}</b>}<i role="button" aria-label="Any weapon" onClick={() => set({ weapon: null })}>×</i></span> : null}
          <span className="sp" />
          <div className="flt"><span>Server</span>
            <button className={filter.region == null ? 'on' : ''} onClick={() => set({ region: null })}>All</button>
            {Object.entries(SERVERS).map(([k, v]) => <button key={k} className={filter.region === k ? 'on' : ''} title={v.name} onClick={() => set({ region: k })}>{v.code}</button>)}
          </div>
          <div className="flt"><span>Sequence</span>
            {SEQS.map(([k, label]) => <button key={label} className={filter.sequence === k ? 'on' : ''} onClick={() => set({ sequence: k })}>{label}</button>)}
          </div>
          {seek ? <span className="seek">Enter: {seek.label}</span> : null}
          <label className="fld"><Search size={12} strokeWidth={2.4} />
            <input value={q} onChange={(event) => setQ(event.target.value)} placeholder="player name, #rank or top 10%" autoComplete="off" aria-label="Find a player, go to a rank or a top %"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && seek) { setQ(''); event.currentTarget.blur(); jumpTo(seek.rank) }
                if (event.key === 'Escape') { setQ(''); event.currentTarget.blur() }
              }} /></label>
        </div>
        {!filtered ? <PinStrip rid={rid} mine={mineHere} follow={followPins} range={range} onGo={goPin} /> : null}
        <BuildHead o={{}} stat={scaleStat(rid)} sort={sort} onSort={(k) => setSort((cur) => cur === k ? 'score' : k as Sort)} />
        <div className="bline" ref={lineRef}
          onPointerDown={(event) => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); dragging.current = true; lineGo(event) }}
          onPointerMove={(event) => { if (dragging.current) lineGo(event) }}
          onPointerUp={() => { dragging.current = false }} onPointerCancel={() => { dragging.current = false }}>
          <i className="bline-win" ref={winRef} />
          <i className="bline-me" ref={meRef} title={myBuild ? `your build, #${grp(myBuild.rank)}` : undefined} />
          {!filtered && n >= 20 ? CUTS.map((c, k) => {
            const edge = (p: number) => Math.max(1, Math.floor(n * p / 100 + 1e-9)), r = edge(c), from = k ? edge(CUTS[k - 1]) : 0
            return <i key={c} className="bline-pc" data-r={r} data-from={from} title={`the edge of the top ${c}%, #${grp(r)}`}><b>{c}%</b></i>
          }) : null}
        </div>
      </div>

      <div id="list">
        {error && d.total == null ? <div className="empty">{noRuleset(error) ? 'no board here yet' : errorText(error)}</div>
          : d.total == null ? <div className="empty">loading...</div>
          : empty ? <div className="empty">{filtered ? <>no matches. <button onClick={clear}>Clear filters</button></> : 'no builds here yet, be the first!'}</div>
          : whole ? <BoardList key={rid} n={n} ver={ver} rowAt={rowAt} need={need} open={open} onToggle={toggle} flash={flash} bar={bar} cover={cover} onRange={onRange} bind={bindList} />
          : <>
            {picked.length ? picked.map((x, i) => <BuildRow key={x.buildId} x={x} i={i} open={open === x.buildId} onToggle={toggle} p={bar(x.score)} />)
              : <div className="empty">none of the loaded builds match "{q.trim()}". <button onClick={() => setQ('')}>Clear</button></div>}
            <div className="foot">{term ? 'found among' : 'sorted from'} the <b>{grp(loaded.length)}</b> loaded builds of <b>{grp(n)}</b>.
              {loaded.length < n ? <> <button onClick={() => { const pg = Math.ceil(loaded.length / PAGE); need(pg * PAGE, pg * PAGE) }}>Load {PAGE} more</button></> : null}
              {' '}<button onClick={() => { setSort('score'); setQ('') }}>Back to the whole board</button></div>
          </>}
      </div>
    </main>
  )
}
