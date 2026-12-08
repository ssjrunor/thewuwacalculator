/*
  Author: Runor Ewhro
  description: every board at once, each board's #1 build as a build row that
               opens its board. attribute wells (keys 1-6) filter, sort chips
               order, and a resonator or player name search finds one.
*/

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Search } from 'lucide-react'
import { ATTR_COLORS, getAttributeIconSrc } from '@/domain/gameData/attributeDisplay'
import { resAttr, resName } from '../model/format'
import { rankedOf } from '../model/players'
import { BuildHead, BuildRow } from '../components/build/BuildRow'
import { useScope } from '../state/ctx'
import { boardPath, fromBoard, plural, type Listed } from '../model/listed'
import { Rule } from './ActivityView'
import { readyFor } from '../model/ready'
import { seeRows } from '../model/seen'
import { startRun } from '../model/boardRun'

const ATTRS = ['aero', 'glacio', 'spectro', 'fusion', 'electro', 'havoc'] as const
type Sort = 'total' | 'dmg' | 'score' | 'at' | 'mine'
const SORTS: Array<[Sort, string]> = [['score', 'Build score'], ['total', 'Most builds'], ['dmg', 'Best DPR'], ['at', 'Latest upload'], ['mine', 'Your rank']]

// rows of a list spanning boards
const ACROSS = { res: true }
// how long the pointer rests on a board's row before its board starts loading
const REST_MS = 120

export function BoardsView() {
  const { boards, mine, go } = useScope()
  const [attr, setAttr] = useState<string>('')
  const [sort, setSort] = useState<Sort>('score')
  const [q, setQ] = useState('')
  const near = useRef<string | undefined>(undefined)
  const resting = useRef(0)
  useEffect(() => () => window.clearTimeout(resting.current), [])

  const list = useMemo(() => (boards?.boards ?? []).flatMap((b) => b.top ? [{ board: b, x: fromBoard(b.resonatorId, b.total, b.top) }] : []), [boards])
  useEffect(() => seeRows(list.map((entry) => entry.x)), [list])
  const myRank = useMemo(() => new Map(rankedOf(mine).map((b) => [b.resonatorId, b.rank / Math.max(1, b.total)])), [mine])

  // keys 1-6 pick an attribute
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement).closest('input, textarea, select')) return
      const i = '123456'.indexOf(event.key)
      if (i >= 0) setAttr((a) => a === ATTRS[i] ? '' : ATTRS[i])
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  const by: Record<Sort, (e: { board: { total: number; topScore: number; updatedAt: number }; x: Listed }) => number> = {
    total: (e) => e.board.total, dmg: (e) => e.x.dpr ?? -1, score: (e) => e.board.topScore, at: (e) => e.board.updatedAt,
    mine: (e) => -(myRank.get(e.x.resonatorId) ?? 9),
  }
  const term = q.trim().toLowerCase()
  const visible = list.filter((e) => (!attr || resAttr(e.x.resonatorId) === attr)
    && (!term || resName(e.x.resonatorId).toLowerCase().includes(term) || (e.x.name ?? '').toLowerCase().includes(term)))
    .sort((a, b) => by[sort](b) - by[sort](a))
  const sum = (boards?.boards ?? []).reduce((n, b) => n + b.total, 0)

  // a row opens its board, and the board steps run through the list as it shows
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
        <div><Rule word="Leaderboards" /><h1 className="pg-h1">Top build per resonator</h1>
          <span className="k-read">{boards ? `${plural(boards.boards.length, 'board')} · ${plural(sum, 'build')}` : ' '}</span></div>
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
        // the board the pointer rests on starts loading; one it passes over does not
        const id = (event.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row
        if (id === near.current) return
        near.current = id
        window.clearTimeout(resting.current)
        const at = visible.find((e) => e.x.buildId === id)
        if (at && event.pointerType !== 'touch') resting.current = window.setTimeout(() => void readyFor({ page: 'board', resonatorId: at.x.resonatorId }), REST_MS)
      }} onPointerLeave={() => { window.clearTimeout(resting.current); near.current = undefined }}>
        {!boards ? <div className="empty">loading...</div>
          : visible.length ? visible.map((e, i) => <BuildRow key={e.x.buildId} x={e.x} i={i} o={ACROSS} open={false} onToggle={openBoard} />)
          : <div className="empty">{list.length ? <>no matches. <button onClick={() => { setAttr(''); setQ('') }}>Clear filters</button></> : 'no ranked boards yet, check back soon'}</div>}
      </div>
    </main>
  )
}
