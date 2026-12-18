/*
  Author: Runor Ewhro
  description: one board as a paged list with its score chart, filters, saved views and rank jumps.
*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { Image, Search, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import type { ScenarioSummary } from '@/domain/leaderboard/api'
import type { LbBoardSort } from '@/domain/entities/leaderboardPreferences'
import { getAttributeIconSrc } from '@/domain/gameData/attributeDisplay'
import { lbq } from '../core/api/queries'
import { errorText, noRuleset } from '../core/errors'
import { erSet, erText, NONE, PAGE, serverFiltered, type Filter } from '../core/boardFilter'
import { boardFace, boardScene, cvGrade, resAttr, resColor, resName, scaleStat, wpnOf, boardThumb, resThumb, wpnThumb } from '../core/game'
import { grp, playerName, plural, share, shareSpan, pct1 } from '../core/text'
import { boardPinned, toggleBoardPin, usePins } from '../viewer/pins'
import { rankedOf } from '../people/players'
import { Ib, PinIb } from '../core/ui/IconButtons'
import { Rule } from '../core/ui/PageHead'
import { BoardList, type ListApi } from './BoardList'
import { BuildHead } from '../build/cells'
import { BuildRow } from '../build/BuildRow'
import { Region } from '../core/ui/marks'
import { useScope } from '../core/scope'
import { useBoardFilter, useLbPref } from '../viewer/prefs'
import { SavedBoardFilters } from './SavedBoardFilters'
import { BoardFilters } from './BoardFilters'
import { clamp } from '../core/motion'
import { matesOf, type Listed } from '../core/rows'
import { reduced, scroller, useKeys, useScrollFrame } from '../core/dom'
import { useOpen } from '../viewer/open'
import { ownsPlayer } from '../viewer/session'
import { BallDial } from './ballDial'
import { BALL, BALL_LINES, HEAD_H, RING, type Tick } from './dial'
import { BoardStep } from './BoardStep'
import { PinStrip } from './PinStrip'
import { useBoardMenus } from './menus'
import { BoardBackdrop } from './BoardBackdrop'
import { DialSwitch, sampleOfRows, spokeAt, statAxes } from './StatRadar'
import { useBoardPages } from './useBoardPages'
import { useErList } from './useErList'
import { polarAt, RingDial } from './ringDial'
import { seekOf } from './seek'
import { dialStore, DialRadar, DialTip, PictureHint, NOWHERE, RingCore, RingLines, SpokeMedian } from './dialHover'
import { TeamWeaponFilters, teamName, MAX_OPTIONS } from './TeamWeaponFilters'
import { BoardScrollbar } from './BoardScrollbar'







type Sort = LbBoardSort
const SORT_BY: Record<Sort, (x: Listed) => number> = {
  rank: (x) => -x.rank, cv: (x) => x.stats ? cvGrade(x.stats) : -1e9, stat: (x) => x.stats?.[scaleStat(x.resonatorId)] ?? -1, er: (x) => x.stats?.energyRegen ?? -1,
  dmg: (x) => x.dpr ?? -1, score: (x) => x.score,
}


// one board after another: the page stays mounted, and the next board renders in it with its own filters and list
export function BoardView({ resonatorId: rid }: { resonatorId: string }) {
  const { mine, live, me, leaving, warm } = useScope()
  // the side the board was stepped to from
  const by = (useLocation().state as { by?: number } | null)?.by ?? 1
  const pins = usePins()
  const stats = useQuery(lbq.boardStats(rid)).data ?? null
  // the filters are per board, and the sort and dial view are shared by all boards; all are persisted
  const [filter, setFilter] = useBoardFilter(rid)
  const [sort, setSort] = useLbPref('board', 'sort')
  const [q, setQ] = useState('')
  const [open, setOpen, toggle] = useOpen()
  const [dial] = useState(dialStore)
  // the dial shows builds by score or, toggled with S, their stats; in stats the pointer selects a spoke
  const [statView, setStatView] = useLbPref('board', 'statView')
  const [flash, setFlash] = useState<number | null>(null)
  // the board's picture, in the ball and open over the whole head; a board without one, or whose picture cannot be
  // drawn, has the ring around its face
  const [broken, setBroken] = useState(false)
  const scene = broken ? null : boardScene(rid)
  const [viewing, setViewing] = useState(false)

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
  // the rows in view, which the pinned strip reads
  const followPins = useRef<((first: number, last: number) => void) | null>(null)

  const filtered = serverFiltered(filter)
  // an Energy Regen range has its own list, read from the server (ErList)
  const erOn = erSet(filter)
  const { key, d, ver, error, need, rowAt, loaded, n } = useBoardPages(rid, filter, range)
  const { erLoaded, erMore } = useErList(rid, filter, erOn ? JSON.stringify([key, filter.erMin, filter.erMax]) : null)

  const scen = useMemo(() => (live?.scenarios ?? []).filter((s) => s.resonatorId === rid).sort((a, b) => a.teamRank - b.teamRank), [live, rid])
  const teams = useMemo(() => {
    const seenTeams = new Map<string, ScenarioSummary>()
    for (const s of scen) if (!seenTeams.has(s.teamKey)) seenTeams.set(s.teamKey, s)
    return [...seenTeams.values()].slice(0, MAX_OPTIONS)
  }, [scen])
  const weapons = useMemo(() => [...new Set(scen.map((s) => s.weaponId))].slice(0, MAX_OPTIONS), [scen])

  // the build count of every team and weapon, in one response; options with none are dimmed and disabled
  const countsRead = useQuery(lbq.boardCounts(rid))
  const counts = useMemo<Record<string, number>>(() => {
    const r = countsRead.data
    if (!r || countsRead.isError) return {}
    return Object.fromEntries([...teams.map((t) => ['t:' + t.teamKey, r.teams[t.teamKey] ?? 0] as const),
      ...weapons.map((w) => ['w:' + w, r.weapons[w] ?? 0] as const)])
  }, [countsRead.data, countsRead.isError, teams, weapons])

  const T = stats?.total ?? (filtered ? 0 : n)
  const scores = useMemo(() => stats?.field ?? [], [stats])
  // the scores with a line, as places on the board: all of them, or the most that fit on the ball's ring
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
  // the line for a score: the first one at or below it
  const tickOf = useCallback((score: number) => {
    let a = 0, b = N - 1
    while (a < b) { const m = (a + b) >> 1; if (field[m] <= score + 1e-6) b = m; else a = m + 1 }
    return a
  }, [field, N])

  const myBuild = rankedOf(mine).find((b) => b.resonatorId === rid) ?? null
  // the viewer's position on this list: the board rank, or their loaded row's rank when filtered
  const myRank = !filtered ? myBuild?.rank ?? null : loaded.find((x) => ownsPlayer(me, x))?.rank ?? null
  const seek = seekOf(q, n, myRank)
  const term = seek ? '' : q.trim().toLowerCase().replace(/\s/g, '')
  // the list is the whole board in rank order; sorting by another column or filtering by name lists the loaded rows,
  // and an Energy Regen range lists the range's loaded rows
  const whole = (sort === 'score' || sort === 'rank') && !term && !erOn
  const pool = erOn ? erLoaded?.rows : loaded
  const picked = useMemo(() => whole || !pool ? [] : pool.filter((x) => !term || (x.name ?? '').toLowerCase().replace(/\s/g, '').includes(term) || (x.uid ?? '').includes(term))
    .sort((a, b) => SORT_BY[sort](b) - SORT_BY[sort](a)), [whole, pool, term, sort])

  // the radar's sample: the server's for the filtered board in rank order, or the shown rows while the list has only
  // loaded rows (a name search, another sort)
  const sampled = useQuery(lbq.boardSample({ resonatorId: rid, team: filter.team ?? undefined, weapon: filter.weapon ?? undefined,
    region: filter.region ?? undefined, sequence: filter.sequence ?? undefined })).data
  const shown = useMemo(() => whole ? null : sampleOfRows(picked), [whole, picked])
  const listN = shown ? shown.at.length : sampled?.total ?? 0
  const axes = useMemo(() => statAxes(shown ?? sampled?.sample, rid, listN), [shown, sampled, rid, listN])
  const flip = Boolean(statView && axes)

  const myTick = myBuild && N ? tickOf(myBuild.score) : -1
  const lit = useMemo(() => filtered || term || erOn ? new Set((term || erOn ? picked : loaded).map((x) => tickOf(x.score))) : null,
    [filtered, term, erOn, picked, loaded, tickOf])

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

  // write the scrollbar and rank range straight to the DOM on every scroll; the range is written only when its text
  // changes
  const shownText = useRef('')
  const paint = useCallback(() => {
    // first and last list positions in view; tied builds share a rank, so the readout uses the rows' ranks
    const [a, b] = range.current
    const ra = rowAt(a - 1)?.rank ?? a, rb = rowAt(b - 1)?.rank ?? b
    const shareText = n ? shareSpan(ra, rb, n) : ''
    const read = whole && n ? `<span class="shr">${shareText}</span>#${grp(ra)}–${grp(rb)} of ${grp(n)}` : `${grp(picked.length)} shown`
    if (toolRead.current && (read !== shownText.current || !toolRead.current.firstChild)) { toolRead.current.innerHTML = read; shownText.current = read }
    // the line covers the current list: its first place at the left edge, its last at the right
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

  // create the dial once and update it on every render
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

  // the dial's inputs besides the pointer, stored for the pointer's own updates (placeDial)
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
    // memoize the dial's inputs, so other renders (a page loading elsewhere, the pulse) do not update it
  }, [ticks, flip, filtered, scene, rid, by, axes, viewing, dial, paint, hasScene])
  // place the drawn tip and highlight the line when the pointer moves over the dial
  const placeDial = useCallback(() => {
    const p = dial.get(), f = fed.current, d = ring.current
    if (d) { d.hov = p.hov; if (p.hov >= 0) d.placeTip() }
    if (f.feed) ball.current?.feed({ ...f.feed, hov: p.hov, spoke: f.flip ? p.spoke : -1 })
    if (headRef.current) headRef.current.style.cursor = f.ticks[p.hov] && !f.filtered && !f.flip ? 'pointer' : ''
  }, [dial])

  useEffect(() => {
    ring.current?.fold(flip ? 1 : 0)
  }, [flip])
  // clear the hovered item when the dial turns or the list changes
  useEffect(() => { dial.set(NOWHERE) }, [dial, flip, key])

  // the head scrolls with the page; once the Builds bar sticks, it shows the board's name and the scrollbar
  useScrollFrame(() => {
    const s = scroller(), el = stkRef.current
    if (!s || !el) return
    const band = document.querySelector<HTMLElement>('.lbs .chb')?.offsetHeight ?? 0
    el.classList.toggle('in', s.scrollTop > 0 && el.getBoundingClientRect().top - s.getBoundingClientRect().top <= band + .5)
  }, [], { resize: true })

  // the depth of the sticky bars over the list
  const cover = useCallback(() => (document.querySelector<HTMLElement>('.lbs .chb')?.offsetHeight ?? 0) + (stkRef.current?.offsetHeight ?? 0), [])

  // a jump requested while the list shows loaded rows waits until the whole list renders
  const later = useRef<{ rank: number; open?: string } | null>(null)
  const jumpTo = useCallback((rank: number, how: { instant?: boolean; open?: string } = {}) => {
    if (!n) return
    const r = clamp(Math.round(rank), 1, n)
    if (!whole) { later.current = { rank: r, open: how.open }; setSort('score'); setQ(''); setFilter((f) => erSet(f) ? { ...f, erMin: null, erMax: null } : f); return }
    const s = scroller(), api = list.current
    if (!s || !api) return
    const y = api.top() + api.off(r - 1) - cover() - 4
    const far = Math.abs(y - s.scrollTop) > 5000
    s.scrollTo({ top: Math.max(0, y), behavior: how.instant || far || reduced() ? 'auto' : 'smooth' })
    setFlash(r)
    if (how.open) setOpen(how.open)
  }, [n, whole, cover, setOpen, setSort, setFilter])
  // a pinned chip scrolls to its build's row
  const goPin = useCallback((rank: number) => jumpTo(rank), [jumpTo])
  const hereId = myBuild?.buildId ?? null, hereRank = myBuild?.rank ?? null, hereScore = myBuild?.score ?? null, myName = mine?.name ?? null
  const mineHere = useMemo(() => hereId && hereRank != null && hereScore != null ? { buildId: hereId, rank: hereRank, score: hereScore, name: myName } : null,
    [hereId, hereRank, hereScore, myName])
  useEffect(() => { if (whole && later.current) { const j = later.current; later.current = null; requestAnimationFrame(() => jumpTo(j.rank, { open: j.open })) } }, [whole, jumpTo])
  useEffect(() => { if (flash == null) return; const t = window.setTimeout(() => setFlash(null), 1700); return () => window.clearTimeout(t) }, [flash])

  // a ?build= link on arrival: find its row among the first pages and scroll it into the list, where useOpen places it
  // under the bars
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
    // opening a build by hand is not an arrival, so read the open build only when the board changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rid, loaded, n, need, jumpTo])

  // keys: 1-5 select a team, Q W E R T a weapon, G the top, shift G the bottom, Y the viewer's build, J and K the row
  // below and above, A the picture
  useKeys((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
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
  })

  // the dial: hover shows a build, and a click scrolls to it and opens it; a top three tag highlights its line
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

  const set = useCallback((patch: Partial<Filter>) => { setFilter((f) => ({ ...f, ...patch })); setOpen(null) }, [setFilter, setOpen])
  const clear = useCallback(() => { setFilter(NONE); setQ(''); setOpen(null) }, [setFilter, setOpen])
  // the menu of a row: its team and weapon as filters, and the board on the page's background menu
  useBoardMenus({ rid, filter, set, clear })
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
                  // the elements BallDial positions at the ends of the score lines
                  if (scene) return <g key={label} className="ball-m" data-i={Math.min(i, N - 1)}><line className="ld" y1={5} y2={12} /><text className="lb" y={24} textAnchor="middle">{label}</text></g>
                  const [x1, y1] = polarAt(i, N, rim + 14), [x2, y2] = polarAt(i, N, rim + 22), [tx, ty] = polarAt(i, N, rim + 32)
                  return <g key={label}><line className="ld" x1={x1} y1={y1} x2={x2} y2={y2} />
                    <text className="lb" x={tx} y={ty + 3} textAnchor={tx > RING.cx + 20 ? 'start' : tx < RING.cx - 20 ? 'end' : 'middle'}>{label}</text></g>
                })}
                {tags.map((t) => {
                  const cls = `ld${ownsPlayer(me, t.x) ? ' me' : ''}`
                  return scene ? <g key={t.x.buildId}><path className={`${cls} ball-m`} data-i={t.i} data-y={t.ty} /></g> : <path key={t.x.buildId} className={cls} d={t.d} />
                })}
              </g>
              {scene ? null : <RingLines dial={dial} ticks={ticks} />}
              {axes ? <DialRadar dial={dial} axes={axes} flip={flip} ball={Boolean(scene)} /> : null}
            </svg>

            <BoardStep rid={rid} off={viewing} warm={(id) => warm({ page: 'board', resonatorId: id })} />
            <div className="h-rule" style={{ top: 22 }}><Rule word="Board" /></div>
            <h1 className={`m-title m${resName(rid).length > 15 ? ' long' : ''}`} style={{ top: 46 }}>{resName(rid)}</h1>
            <div className="m-read m" style={{ top: 104 }}>
              <img className="gl" style={{ width: '.85rem', height: '.85rem' }} src={getAttributeIconSrc(attr) ?? ''} alt="" />
              <span className="k-read" style={{ textTransform: 'capitalize' }}>{attr} · {plural(T, 'build')}</span>
            </div>

            <TeamWeaponFilters rid={rid} teams={teams} weapons={weapons} counts={counts} filter={filter} set={set} />
            {scene ? <>
              {/* the ball has no space for text, so the switch and the stat labels are below it */}
              {viewing || flip ? null : <PictureHint dial={dial} ticks={ticks} />}
              {axes ? <div className="core m cx" style={{ left: BALL.cx, top: 434 }}><DialSwitch stats={flip} onChange={setStatView} /></div> : null}
              {flip && axes ? <div className="lns-say m cx" style={{ left: BALL.cx, top: 473 }}>
                <SpokeMedian dial={dial} axes={axes} />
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
              const you = ownsPlayer(me, t.x)
              return (
                <button key={k} data-tick={t.i} className={`tag${you ? ' me' : ''}`} style={{ left: 888, top: t.ty - 21.6 }} onClick={(event) => { event.stopPropagation(); jumpTo(t.x.rank, { open: t.x.buildId }) }}>
                  <span className="rk">{String(t.x.rank).padStart(2, '0')}</span>
                  <span className="nm"><Region region={t.x.region} />{playerName(t.x)}{you ? <span className="k-you" style={{ marginLeft: 0 }}>you</span> : null}</span>
                  <span className="k-b">{pct1(t.x.score)}</span>
                </button>
              )
            })}
            {N ? <>
              <div className="note" style={{ left: 888, top: 228 }}>Top score<b>{pct1(hi)}</b></div>
              <div className="note" style={{ left: 1040, top: 228 }}>Median score<b>{pct1(scores[Math.max(0, Math.round(scores.length / 2) - 1)])}</b></div>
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

        <SavedBoardFilters rid={rid} filter={filter} apply={(f) => { setFilter({ ...NONE, ...f }); setOpen(null) }} />
      </div>

      <div className="stk" ref={stkRef}>
        <div className="sc-tools">
          <span className="hand" aria-hidden><img src={boardThumb(rid)} alt="" /><b>{resName(rid)}</b></span>
          <h2 className="k-ttl">Builds</h2><span className="k-read" ref={toolRead} />
          {whole && !team && !wpn ? <div className="bkeys" aria-hidden><span><kbd>G</kbd>top</span>{myRank ? <span><kbd>Y</kbd>you</span> : null}<span><kbd>J</kbd><kbd>K</kbd>rows</span></div> : null}
          {team ? <span className="chip tm" title={teamName(team, rid)} aria-label={`Team: ${teamName(team, rid)}`}>
            {matesOf(team.members, rid).map((id) => <img key={id} src={resThumb(id)} alt="" />)}<i role="button" aria-label="Any team" onClick={() => set({ team: null })}>×</i></span> : null}
          {wpn ? <span className="chip tm" title={wpn.name} aria-label={`Weapon: ${wpn.name}`}>
            {wpn.icon ? <img src={wpnThumb(wpn)} alt="" /> : <b>{wpn.name}</b>}<i role="button" aria-label="Any weapon" onClick={() => set({ weapon: null })}>×</i></span> : null}
          <span className="sp" />
          <BoardFilters filter={filter} set={set} sample={sampled?.sample} sampled={sampled?.total ?? 0} />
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
        <BoardScrollbar n={n} filtered={filtered} mine={myBuild?.rank ?? null} lineRef={lineRef} winRef={winRef} meRef={meRef} onGo={(rank) => jumpTo(rank, { instant: true })} />
      </div>

      <div id="list">
        {error && d.total == null ? <div className="empty">{noRuleset(error) ? 'no board here yet' : errorText(error)}</div>
          : d.total == null ? <div className="empty">loading...</div>
          : empty ? <div className="empty">{filtered ? <>no matches. <button onClick={clear}>Clear filters</button></> : 'no builds here yet, be the first!'}</div>
          : whole ? <BoardList key={rid} n={n} ver={ver} rowAt={rowAt} need={need} open={open} onToggle={toggle} flash={flash} bar={bar} cover={cover} onRange={onRange} bind={bindList} />
          : erOn && erLoaded?.total == null ? <div className="empty">{erLoaded?.error ? errorText(erLoaded.error) : 'loading...'}</div>
          : <>
            {picked.length ? picked.map((x, i) => <BuildRow key={x.buildId} x={x} i={i} open={open === x.buildId} onToggle={toggle} p={bar(x.score)} />)
              : <div className="empty">{term ? <>none of the {erOn ? 'listed' : 'loaded'} builds match "{q.trim()}"{erOn ? ` at ${erText(filter.erMin, filter.erMax)} ER` : ''}.</>
                : erLoaded?.total ? <>none found down to #{grp(erLoaded.searched)} yet.</>
                : <>no builds have {erText(filter.erMin, filter.erMax)} ER.</>}{' '}
                <button onClick={() => { setQ(''); setFilter((f) => ({ ...f, erMin: null, erMax: null })) }}>Clear</button></div>}
            {erOn && erLoaded ? <div className="foot"><b>{grp(erLoaded.rows.length)}</b> of <b>{grp(erLoaded.total ?? 0)}</b> builds at {erText(filter.erMin, filter.erMax)} ER.
              {erLoaded.next ? <> <button disabled={erLoaded.loading} onClick={() => erMore(erLoaded)}>{erLoaded.loading ? 'Loading...' : 'Load more'}</button></> : null}
              {erLoaded.error && erLoaded.total != null ? <> {errorText(erLoaded.error)}</> : null}
              {' '}<button onClick={() => { setSort('score'); setQ(''); setFilter((f) => ({ ...f, erMin: null, erMax: null })) }}>Back to the whole board</button></div>
            : <div className="foot">{term ? 'found among' : 'sorted from'} the <b>{grp(loaded.length)}</b> loaded builds of <b>{grp(n)}</b>.
              {loaded.length < n ? <> <button onClick={() => { const pg = Math.ceil(loaded.length / PAGE); need(pg * PAGE, pg * PAGE) }}>Load {PAGE} more</button></> : null}
              {' '}<button onClick={() => { setSort('score'); setQ(''); setFilter((f) => ({ ...f, erMin: null, erMax: null })) }}>Back to the whole board</button></div>}
          </>}
      </div>
    </main>
  )
}
