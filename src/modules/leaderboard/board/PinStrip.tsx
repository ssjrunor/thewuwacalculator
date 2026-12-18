/*
  Author: Runor Ewhro
  description: the viewer's own and pinned players' builds on the board, in board order, following the rows in view.
*/

import { useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type ReactElement } from 'react'
import { ChevronLeft, ChevronRight, Crosshair, Pin } from 'lucide-react'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import type { MenuEntry } from '@/shared/ui/CtxMenu.tsx'
import { useQuery } from '@tanstack/react-query'
import type { BoardPinRow } from '@/domain/leaderboard/api'
import { lbq } from '../core/api/queries'
import { grp, playerName, pct1 } from '../core/text'
import { usePins } from '../viewer/pins'
import { reduced } from '../core/dom'
import { pvPlayer } from '../core/ui/hoverMarks'
import { AngelLight, AngelMark, angelVars, ButtonFace } from '../people/Angel'
import { tiltRef } from '../people/angelTilt'
import { useLbMenu } from '../menus/menus'
import { LookAvatar, NamecardBack } from '../people/PlayerFace'

// a chip's icon: the profile's avatar, or the name's first letter
const Icon = ({ row }: { row: BoardPinRow }) => <LookAvatar look={row.look} name={row.name} className="bps-i" />

function PinChip({ row, onGo }: { row: BoardPinRow; onGo: () => void }) {
  const menu = useLbMenu()
  const look = row.look, name = playerName(row), place = <><span className="bps-r">#{grp(row.rank)}</span><span className="bps-s">{pct1(row.score)}</span></>
  const props = { ...pvPlayer({ uid: row.uid, buildId: row.buildId, slug: row.slug, name: row.name }), 'data-r': row.rank, onClick: onGo }
  // the chip's menu: its row on this board, then the player
  const items = (): MenuEntry[] => [
    { id: 'pin:row', label: 'Show on board', icon: <Crosshair size="1em" />, onSelect: onGo },
    ...menu.player({ uid: row.uid, buildId: row.buildId, ...(row.slug ? { slug: row.slug } : {}), name, faces: [row.formId] }),
  ]
  const chip = (body: ReactElement) => <ContextTrigger asChild ownsLinks ariaLabel={`${name} actions`} getItems={items}>{body}</ContextTrigger>
  if (look?.angel) {
    return chip(
      <button className="bps-c k-nc ang agb" ref={tiltRef} style={angelVars(look.accent, look.accent2)} {...props}>
        <NamecardBack look={look} />
        <Icon row={row} /><span className="agn">{name}</span><AngelMark />{place}<ButtonFace /><AngelLight />
      </button>
    )
  }
  return chip(
    <button className="bps-c" style={look?.accent ? { '--me': look.accent } as CSSProperties : undefined} {...props}>
      <Icon row={row} /><span className="bps-n">{name}</span>{place}
    </button>
  )
}

export function PinStrip({ rid, mine, follow, range, onGo }: {
  rid: string
  // the viewer's ranked build here
  mine: { buildId: string; rank: number; score: number; name: string | null } | null
  // called by the board with the first and last rank in view
  follow: MutableRefObject<((first: number, last: number) => void) | null>
  // the first and last rank in view
  range: MutableRefObject<[number, number]>
  onGo: (rank: number) => void
}) {
  const pins = usePins()
  // the request's pins in a stable order: uids, and a build for players who hide their uid. the viewer's own build is
  // sent by its id, which returns their look
  const mineId = mine?.buildId ?? null
  const any = pins.players.length > 0
  const refs = useMemo(() => ({
    uids: [...new Set(pins.players.flatMap((p) => p.uid ? [p.uid] : []))].sort(),
    builds: [...new Set([...pins.players.flatMap((p) => p.uid ? [] : p.buildId ? [p.buildId] : []), ...(mineId ? [mineId] : [])])].sort(),
  }), [pins.players, mineId])
  const rows = useQuery({ ...lbq.boardPins(rid, refs), enabled: any }).data?.rows
  const shown = useMemo(() => any ? (rows ?? []).filter((row) => row.buildId !== mineId) : [], [any, rows, mineId])
  // the viewer first, with their own name when the board shows them as anonymous
  const chips = useMemo<BoardPinRow[]>(() => {
    if (!mine) return shown
    const own = rows?.find((row) => row.buildId === mine.buildId)
      ?? { rank: mine.rank, buildId: mine.buildId, formId: '', uid: null, name: mine.name, region: null, score: mine.score, look: null }
    return [own, ...shown]
  }, [shown, rows, mine])

  const strip = useRef<HTMLDivElement>(null)
  const [ends, setEnds] = useState<[boolean, boolean]>([true, true])
  const atEnds = () => {
    const el = strip.current
    if (!el) return
    const next: [boolean, boolean] = [el.scrollLeft < 2, el.scrollLeft > el.scrollWidth - el.clientWidth - 2]
    setEnds((was) => was[0] === next[0] && was[1] === next[1] ? was : next)
  }
  // update the scroll-end state when the strip or its chips change size
  useEffect(() => {
    const el = strip.current
    if (!el) return
    atEnds()
    const seen = new ResizeObserver(atEnds)
    seen.observe(el)
    return () => seen.disconnect()
  }, [chips])

  // highlight chips of builds in view, and scroll the strip to the players around the first row in view
  const lead = useRef(-1)
  useEffect(() => {
    lead.current = -1
    follow.current = (first, last) => {
      const el = strip.current
      if (!el) return
      const els = [...el.querySelectorAll<HTMLElement>('.bps-c')]
      // exclude the viewer's chip from the scroll position, because it is out of board order
      let k = mine ? 1 : 0
      els.forEach((c, i) => { const r = Number(c.dataset.r); c.classList.toggle('in', r >= first && r <= last); if (r < first && !(mine && i === 0)) k++ })
      const at = Math.max(0, Math.min(els.length - 1, k - 1))
      if (at === lead.current || !els[at]) return
      const jump = lead.current < 0
      lead.current = at
      el.scrollTo({ left: els[at].offsetLeft - el.offsetLeft - 8, behavior: jump || reduced() ? 'auto' : 'smooth' })
    }
    follow.current(...range.current)
    return () => { follow.current = null }
  }, [follow, range, chips, mine])

  if (!shown.length) return null
  const page = (by: number) => strip.current?.scrollBy({ left: by * strip.current.clientWidth * .8, behavior: reduced() ? 'auto' : 'smooth' })
  return (
    <div className="bps" role="group" aria-label="Pinned players on this board">
      <span className="bps-h"><Pin size={11} strokeWidth={2.4} /><b>{grp(shown.length)}</b> pinned here</span>
      <button className="bps-a" aria-label="Scroll left" disabled={ends[0]} onClick={() => page(-1)}><ChevronLeft size={13} strokeWidth={2.4} /></button>
      <div className={`bps-l${ends[0] ? '' : ' fl'}${ends[1] ? '' : ' fr'}`} ref={strip} onScroll={atEnds}>
        {chips.map((row) => <PinChip key={row.buildId} row={row} onGo={() => onGo(row.rank)} />)}
      </div>
      <button className="bps-a" aria-label="Scroll right" disabled={ends[1]} onClick={() => page(1)}><ChevronRight size={13} strokeWidth={2.4} /></button>
    </div>
  )
}
