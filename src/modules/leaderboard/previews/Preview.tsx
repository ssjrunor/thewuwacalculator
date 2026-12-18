/*
  Author: Runor Ewhro
  description: hover previews for player and board links (core/ui/hoverMarks.ts): a board's top three, or a player's
               card, in one layer per page.
*/

import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import { useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import type { BoardRow } from '@/domain/leaderboard/api'
import { getBuildEvaluationGrade } from '@/domain/evaluation/buildPresentation'
import { lbq } from '../core/api/queries'
import { boardArt, boardFace, resName, wpnOf, resThumb, wpnThumb, gradeInk } from '../core/game'
import { grp, monthDay, playerName, pct1 } from '../core/text'
import { type Who } from '../core/routes'
import { Region } from '../core/ui/marks'
import { useScope } from '../core/scope'
import { teammates } from '../core/rows'
import { reduced } from '../core/dom'
import { formatTruncCompact } from '@/shared/lib/number'
import { addHoverSurface } from '../hover/intent'

import { PlayerCard } from '../people/PlayerCard'

// how long the pointer rests on a name or board link before its card opens, since opening requests data
const PREVIEW_DELAY_MS = 240

type Target = { kind: 'board'; id: string } | { kind: 'player'; who: Who; name: string | null }

const keyOf = (t: Target) => t.kind === 'board' ? `b:${t.id}` : `p:${t.who.uid ?? ''}:${t.who.buildId}`

function targetOf(el: HTMLElement): Target | null {
  const d = el.dataset
  if (d.pv === 'b' && d.pvId) return { kind: 'board', id: d.pvId }
  if (d.pv === 'p' && (d.pvUid || d.pvBuild)) return { kind: 'player', who: { uid: d.pvUid || null, buildId: d.pvBuild ?? '', ...(d.pvSlug ? { slug: d.pvSlug } : {}) }, name: d.pvName || null }
  return null
}


function Kit({ row }: { row: { resonatorId: string; scenario: BoardRow['scenario'] } }) {
  const weapon = wpnOf(row.scenario.weaponId)
  return (
    <span className="pvc-kit">
      {teammates(row).map((id) => <img key={id} src={resThumb(id)} alt={resName(id)} decoding="async" />)}
      {weapon?.icon ? <img className="w" src={wpnThumb(weapon)} alt={weapon.name} decoding="async" /> : null}
    </span>
  )
}

function BoardCard({ id }: { id: string }) {
  const { boards, mine } = useScope()
  const summary = boards?.boards.find((b) => b.resonatorId === id) ?? null
  const rows = useQuery({ ...lbq.board({ resonatorId: id, limit: 3 }), enabled: Boolean(summary), select: (r) => r.rows }).data ?? null
  const top = rows?.[0] ?? summary?.top ?? null
  const yours = mine?.builds.find((b) => b.resonatorId === id && b.rank != null) ?? null
  const you = yours ? (yours.rank === 1 ? 'you hold #1' : `you are #${yours.rank}`) : null
  const art = boardArt(id)
  // the card renders before its picture loads
  const [drawn, setDrawn] = useState(false)
  return (
    <div className={`pvc-card${art ? ' art' : ''}`}>
      {art ? <img className={`pvc-art${drawn ? ' in' : ''}`} src={art} alt="" decoding="async" onLoad={() => setDrawn(true)} /> : null}
      <div className="pvc-top">
        <img className="pvc-res" src={boardFace(id)} alt="" />
        <div className="pvc-nm">
          <h3>{resName(id)}</h3>
          <div className="pvc-meta">{summary ? <><span><b>{summary.total.toLocaleString('en-US')}</b> {summary.total === 1 ? 'entry' : 'entries'}</span>
            <span>updated {monthDay(summary.updatedAt)}</span></> : <span>no ranked builds yet</span>}{you ? <span>{you}</span> : null}</div>
        </div>
      </div>
      {top ? (
        <div className="pvc-body">
          <div className="pvc-lead" style={{ '--g': gradeInk(top.score) } as CSSProperties}>
            <span className="who"><Region region={top.region} />{playerName(top)}<em>#1</em></span>
            <span className="big">{formatTruncCompact(top.score, 1)}<small>%</small><em>{getBuildEvaluationGrade(top.score)}</em></span>
            <span className="pvc-kr"><Kit row={{ resonatorId: id, scenario: top.scenario }} />{top.dpr != null ? <span className="dp"><b>{grp(top.dpr)}</b> DPR</span> : null}</span>
          </div>
          {rows && rows.length > 1 ? (
            <div className="pvc-rest">{rows.slice(1, 3).map((x, i) => (
              <div key={x.buildId} style={{ '--i': i + 1, '--g': gradeInk(x.score) } as CSSProperties}>
                <span className="r">#{x.rank}</span><Region region={x.region} /><span className="p">{playerName(x)}</span><b>{pct1(x.score)}</b>
              </div>))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

// the card's current and target position, updated per frame outside React; one layer mounts at a time, so one
// controller serves it
const c = {
  el: null as HTMLDivElement | null,
  on: false, key: '', mx: 0, my: 0, px: 0, py: 0, raf: 0, shut: 0, snap: false,
  tx: 0, ty: 0,
  place() {
    c.raf = 0
    const el = c.el
    if (!el) return
    const w = el.offsetWidth, h = el.offsetHeight, m = 10
    let l = c.mx + 22, t = c.my + 18
    if (l + w > innerWidth - m) l = c.mx - 22 - w
    // leave space for the submit bar at the bottom
    if (t + h > innerHeight - 72) t = c.my - h - 14
    l = Math.max(m, l); t = Math.max(m, t)
    if (c.snap) { c.px = l; c.py = t; c.snap = false }
    const still = reduced()
    const vx = l - c.px, vy = t - c.py
    const k = still ? 1 : .22
    c.px += vx * k; c.py += vy * k
    if (Math.abs(l - c.px) < .3) c.px = l
    if (Math.abs(t - c.py) < .3) c.py = t
    const settled = c.px === l && c.py === t
    const lean = !still && !settled
    const cl = (v: number, n: number) => Math.max(-n, Math.min(n, v)).toFixed(2)
    el.style.translate = `${Math.round(c.px)}px ${Math.round(c.py)}px`
    el.style.transformOrigin = `${l < c.mx ? 'right' : 'left'} ${t < c.my ? 'bottom' : 'top'}`
    const angel = !still && el.querySelector('.pvc-card.ang') !== null
    if (angel) {
      c.tx = Math.abs(c.tx) < .05 ? 0 : c.tx * .86
      c.ty = Math.abs(c.ty) < .05 ? 0 : c.ty * .86
      el.style.setProperty('--ry', `${c.tx.toFixed(2)}deg`)
      el.style.setProperty('--rx', `${c.ty.toFixed(2)}deg`)
      el.style.setProperty('--bx', `${cl(-c.tx * 1.1, 9)}px`)
      el.style.setProperty('--by', `${cl(c.ty * 1.1, 6)}px`)
      el.style.setProperty('--mx', (c.tx / 14).toFixed(3))
      el.style.setProperty('--my', (-c.ty / 14).toFixed(3))
    } else {
      el.style.setProperty('--ry', lean ? `${cl(vx * .05, 6)}deg` : '0deg')
      el.style.setProperty('--rx', lean ? `${cl(-vy * .05, 5)}deg` : '0deg')
      el.style.setProperty('--bx', lean ? `${cl(-vx * .1, 9)}px` : '0px')
      el.style.setProperty('--by', lean ? `${cl(-vy * .1, 6)}px` : '0px')
    }
    if (!settled || (angel && (c.tx || c.ty))) c.raf = requestAnimationFrame(c.place)
  },
  kick() { if (!c.raf) c.place() },
  hide() {
    window.clearTimeout(c.shut)
    c.on = false; c.key = ''
    c.el?.classList.remove('on', 'warm')
  },
}
const attach = (el: HTMLDivElement | null) => { c.el = el }

// one per page: reads the link under the cursor and positions its preview card
export function PreviewLayer() {
  const [target, setTarget] = useState<Target | null>(null)
  const [stamp, setStamp] = useState(0)
  const location = useLocation()

  // a new subject is laid out first, then moved into place
  useLayoutEffect(() => {
    if (!stamp) return
    cancelAnimationFrame(c.raf)
    c.place()
  }, [stamp])

  useEffect(() => {
    const show = (el: HTMLElement, x: number, y: number) => {
      const t = targetOf(el)
      const el2 = c.el
      if (!t || !el2) return
      window.clearTimeout(c.shut)
      c.mx = x; c.my = y
      const warm = c.on
      const key = keyOf(t)
      el2.classList.add('on')
      el2.classList.toggle('warm', warm)
      c.on = true
      if (key !== c.key || !warm) {
        c.key = key
        if (!warm) c.snap = true
        setTarget(t)
        setStamp((n) => n + 1)
      } else c.kick()
    }
    const clamp = (v: number, n: number) => Math.max(-n, Math.min(n, v))
    // the pointer reader (hover/intent.ts) opens a card once the pointer rests on a link, and swaps it at once while open
    const removeSurface = addHoverSurface({
      selector: '[data-pv]',
      delay: PREVIEW_DELAY_MS,
      isOpen: () => c.on,
      open: show,
      leave: () => { window.clearTimeout(c.shut); c.shut = window.setTimeout(c.hide, 70) },
      move: (x, y) => {
        c.tx = clamp(x - c.mx, 13) * .6
        c.ty = clamp(c.my - y, 12) * .5
        c.mx = x; c.my = y
        c.kick()
      },
      close: () => { if (c.on) c.hide() },
      focus: (el) => { const r = el.getBoundingClientRect(); show(el, r.left + 8, r.bottom - 4) },
    })
    // a card that loads after it was placed can grow, so place it again
    const resized = new ResizeObserver(() => { if (c.on) c.kick() })
    if (c.el) resized.observe(c.el)
    return () => {
      resized.disconnect()
      removeSurface()
      window.clearTimeout(c.shut)
      cancelAnimationFrame(c.raf)
    }
  }, [])

  // close it when the page changes
  useEffect(() => { c.hide() }, [location.pathname, location.search])

  return (
    <div ref={attach} className="pvc" aria-hidden="true">
      {target ? (
        <div key={stamp} className="pvc-in">
          {target.kind === 'board' ? <BoardCard id={target.id} /> : <PlayerCard who={target.who} name={target.name} />}
        </div>
      ) : null}
    </div>
  )
}
