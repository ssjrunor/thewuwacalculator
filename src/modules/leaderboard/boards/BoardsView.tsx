/*
  Author: Runor Ewhro
  description: every board with its #1 build as a row, filtered by attribute (keys 1-6), sorted, and searched by
               resonator or player name.
*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Search } from 'lucide-react'
import { ATTR_COLORS, getAttributeIconSrc } from '@/domain/gameData/attributeDisplay'
import { resAttr, resName } from '../core/game'
import { rankedOf } from '../people/players'
import { BuildHead } from '../build/cells'
import { BuildRow } from '../build/BuildRow'
import { useScope } from '../core/scope'
import { useLbPref } from '../viewer/prefs'
import type { LbIndexSort } from '@/domain/entities/leaderboardPreferences'
import { boardPath } from '../core/routes'
import { fromBoard, type Listed } from '../core/rows'
import { plural } from '../core/text'
import { PageTitle } from '../core/ui/PageHead'
import { seeRows } from '../core/seen'
import { startRun } from '../viewer/boardRun'
import { useKeys } from '../core/dom'

const ATTRS = ['aero', 'glacio', 'spectro', 'fusion', 'electro', 'havoc'] as const
type Sort = LbIndexSort
const SORTS: Array<[Sort, string]> = [['score', 'Build score'], ['total', 'Most builds'], ['dmg', 'Best DPR'], ['at', 'Latest upload'], ['mine', 'Your rank']]

// rows of a list spanning boards
const ACROSS = { res: true, opens: 'board' } as const
// how long the pointer rests on a board's row before its board is prefetched
const REST_MS = 120

export function BoardsView() {
  const { boards, mine, go, warm } = useScope()
  const [attr, setAttr] = useLbPref('index', 'attribute')
  const [sort, setSort] = useLbPref('index', 'sort')
  const [q, setQ] = useState('')
  const near = useRef<string | undefined>(undefined)
  const resting = useRef(0)
  useEffect(() => () => window.clearTimeout(resting.current), [])

  const list = useMemo(() => (boards?.boards ?? []).flatMap((b) => b.top ? [{ board: b, x: fromBoard(b.resonatorId, b.total, b.top) }] : []), [boards])
  useEffect(() => seeRows(list.map((entry) => entry.x)), [list])
  const myRank = useMemo(() => new Map(rankedOf(mine).map((b) => [b.resonatorId, b.rank / Math.max(1, b.total)])), [mine])

  // keys 1-6 select an attribute
  useKeys((event) => {
    const i = '123456'.indexOf(event.key)
    if (i >= 0) setAttr((was) => was === ATTRS[i] ? '' : ATTRS[i])
  })

  const by: Record<Sort, (e: { board: { total: number; topScore: number; updatedAt: number }; x: Listed }) => number> = {
    total: (e) => e.board.total, dmg: (e) => e.x.dpr ?? -1, score: (e) => e.board.topScore, at: (e) => e.board.updatedAt,
    mine: (e) => -(myRank.get(e.x.resonatorId) ?? 9),
  }
  const term = q.trim().toLowerCase()
  const visible = list.filter((e) => (!attr || resAttr(e.x.resonatorId) === attr)
    && (!term || resName(e.x.resonatorId).toLowerCase().includes(term) || (e.x.name ?? '').toLowerCase().includes(term)))
    .sort((a, b) => by[sort](b) - by[sort](a))
  const sum = (boards?.boards ?? []).reduce((n, b) => n + b.total, 0)

  // a row opens its board, and the board's step buttons follow this list's order
  const shown = useRef(visible)
  useLayoutEffect(() => { shown.current = visible })
  const openBoard = useCallback((buildId: string) => {
    const at = shown.current.find((v) => v.x.buildId === buildId)
    if (!at) return
    startRun(shown.current.map((v) => v.x.resonatorId))
    go(boardPath(at.x.resonatorId))
  }, [go])

  return (
    <main className="lpage tp">
      <section className="tp-top">
        <PageTitle over="Leaderboards" title="Top build per resonator" read={boards ? `${plural(boards.boards.length, 'board')} · ${plural(sum, 'build')}` : null} />
        <div className="wells six">
          {ATTRS.map((a, i) => (
            <button key={a} title={a} onClick={() => setAttr((cur) => cur === a ? '' : a)} aria-pressed={attr === a}>
              <span className={`k-well${attr === a ? ' on' : ''}`} style={{ '--res': ATTR_COLORS[a] } as CSSProperties}>
                <img className="ai" src={getAttributeIconSrc(a) ?? ''} alt={a} /><span className="k-key">{i + 1}</span>
              </span>
              <small>{a}</small>
            </button>
          ))}
        </div>
      </section>
      <div className="av-bar">
        <div className="flt"><span>Sort</span>{SORTS.filter(([key]) => key !== 'mine' || myRank.size).map(([key, label]) => (
          <button key={key} className={sort === key ? 'on' : ''} onClick={() => setSort(key)}>{label}</button>))}</div>
        {attr ? <span className="chip" style={{ textTransform: 'capitalize' }}>{attr}<i role="button" aria-label="Every attribute" onClick={() => setAttr('')}>×</i></span> : null}
        <span className="k-read">{visible.length} shown</span><span className="sp" />
        <label className="fld"><Search size={12} strokeWidth={2.4} /><input value={q} onChange={(event) => setQ(event.target.value)} placeholder="filter by resonator or leading player" autoComplete="off" aria-label="filter by resonator or leading player" /></label>
      </div>
      <BuildHead o={{ res: true }} />
      <div id="list" onPointerOver={(event) => {
        // preload the board under a resting pointer
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row
        if (id === near.current) return
        near.current = id
        window.clearTimeout(resting.current)
        const at = visible.find((e) => e.x.buildId === id)
        if (at && event.pointerType !== 'touch') resting.current = window.setTimeout(() => warm({ page: 'board', resonatorId: at.x.resonatorId }), REST_MS)
      }} onPointerLeave={() => { window.clearTimeout(resting.current); near.current = undefined }}>
        {!boards ? <div className="empty">loading...</div>
          : visible.length ? visible.map((e, i) => <BuildRow key={e.x.buildId} x={e.x} i={i} o={ACROSS} open={false} onToggle={openBoard} />)
          : <div className="empty">{list.length ? <>no matches. <button onClick={() => { setAttr(''); setQ('') }}>Clear filters</button></> : 'no ranked boards yet, check back soon'}</div>}
      </div>
    </main>
  )
}
