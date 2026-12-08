/*
  Author: Runor Ewhro
  description: the board's pinned strip, under the Builds bar: the viewer's own build first, then one chip per pinned
               player with a build on the board, in board order, each with their icon, name, place and score. the
               strip follows the rows in view, and a chip opens that build.
*/

import { useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from 'react'
import { ChevronLeft, ChevronRight, Pin } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { BoardPinRow } from '@/domain/leaderboard/api'
import { formatTruncCompact } from '@/shared/lib/number'
import { lbApi } from '../../api/client'
import { lbq } from '../../api/queries'
import { grp, initialOf } from '../../model/format'
import { usePins } from '../../model/pins'
import { playerName } from '../../model/players'
import { reduced } from '../../model/listed'
import { pvPlayer } from '../Preview'
import { Framed } from '../profile/Framed'
import { AngelGlass, AngelLight, AngelMark, angelVars, ButtonFace } from '../profile/Angel'
import { tiltRef } from '../profile/angelTilt'

const pct = (v: number) => `${formatTruncCompact(v, 1)}%`

// the icon by a name: the profile's avatar, or its first letter
function Icon({ row }: { row: BoardPinRow }) {
  const look = row.look
  // an angel's avatar is under glass, lit by their banner
  return look?.avatar ? <Framed className="bps-i" src={lbApi.mediaUrl(look.avatar)} frame={look.avatarFrame}>
    {look.angel ? <AngelGlass src={lbApi.mediaUrl(look.avatar)} frame={look.avatarFrame} banner={look.banner ? lbApi.mediaUrl(look.banner) : null} /> : null}</Framed>
    : <span className="bps-i mono">{initialOf(look?.displayName || row.name)}</span>
}

function PinChip({ row, onGo }: { row: BoardPinRow; onGo: () => void }) {
  const look = row.look, name = playerName(row), place = <><span className="bps-r">#{grp(row.rank)}</span><span className="bps-s">{pct(row.score)}</span></>
  const props = { ...pvPlayer({ uid: row.uid, buildId: row.buildId, name: row.name }), 'data-r': row.rank, onClick: onGo }
  if (look?.angel) {
    return (
      <button className="bps-c k-nc ang agb" ref={tiltRef} style={angelVars(look.accent, look.accent2)} {...props}>
        {look.banner ? <Framed className="k-nc-bg" src={lbApi.mediaUrl(look.banner)} frame={look.bannerFrame} /> : <span className="k-nc-bg" />}
        <Icon row={row} /><span className="agn">{name}</span><AngelMark />{place}<ButtonFace /><AngelLight />
      </button>
    )
  }
  return (
    <button className="bps-c" style={look?.accent ? { '--me': look.accent } as CSSProperties : undefined} {...props}>
      <Icon row={row} /><span className="bps-n">{name}</span>{place}
    </button>
  )
}

export function PinStrip({ rid, mine, follow, range, onGo }: {
  rid: string
  // the viewer's ranked build here
  mine: { buildId: string; rank: number; score: number; name: string | null } | null
  // the board calls it with the first and last rank in view
  follow: MutableRefObject<((first: number, last: number) => void) | null>
  // the first and last rank in view now
  range: MutableRefObject<[number, number]>
  onGo: (rank: number) => void
}) {
  const pins = usePins()
  // the pins by uid, and by a build for players who hide their uid, in one stable order for the request; the viewer's
  // own build is sent by its id, so their chip comes back with their look
  const mineId = mine?.buildId ?? null
  const any = pins.players.length > 0
  const refs = useMemo(() => ({
    uids: [...new Set(pins.players.flatMap((p) => p.uid ? [p.uid] : []))].sort(),
    builds: [...new Set([...pins.players.flatMap((p) => p.uid ? [] : p.buildId ? [p.buildId] : []), ...(mineId ? [mineId] : [])])].sort(),
  }), [pins.players, mineId])
  const rows = useQuery({ ...lbq.boardPins(rid, refs), enabled: any }).data?.rows
  const shown = useMemo(() => any ? (rows ?? []).filter((row) => row.buildId !== mineId) : [], [any, rows, mineId])
  // the viewer first, as the board shows them; a viewer the board names only as anonymous shows their own name here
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
  // the ends stay fixed while the chips change and the strip resizes
  useEffect(() => {
    const el = strip.current
    if (!el) return
    atEnds()
    const seen = new ResizeObserver(atEnds)
    seen.observe(el)
    return () => seen.disconnect()
  }, [chips])

  // chips of builds in view light up, and the strip brings the players around the first row in view to its start
  const lead = useRef(-1)
  useEffect(() => {
    lead.current = -1
    follow.current = (first, last) => {
      const el = strip.current
      if (!el) return
      const els = [...el.querySelectorAll<HTMLElement>('.bps-c')]
      // the viewer's chip leads the strip out of board order, so it does not count toward the place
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
