/*
  Author: Runor Ewhro
  description: the pinned list under the page navigation: pinned players and boards with their new uploads, filtered
               and ordered.
*/

import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { FeedResponse } from '@/domain/leaderboard/api'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import { boardThumb, resName, resThumb } from '../core/game'
import { boardPath, LB } from '../core/routes'
import { useScope } from '../core/scope'
import { agoLong, initialOf, plural, share } from '../core/text'
import { boardEntries, playerEntries, useLinkAct } from '../menus/menus'
import { rankedOf } from '../people/players'
import { toggleBoardPin, togglePlayerPin, usePins, type PinnedPlayer } from '../viewer/pins'
import { useLbPref } from '../viewer/prefs'

// a pinned player's or board's feed state: uploads since the feed was last read, and the latest one
interface PinUploads { fresh: number; at: number }

export function uploadsByPin(feed: FeedResponse | null) {
  const players = new Map<string, PinUploads>(), boards = new Map<string, PinUploads>()
  if (!feed) return { players, boards }
  const seen = feed.seenAt ?? 0
  const add = (m: Map<string, PinUploads>, k: string, at: number) => {
    const h = m.get(k) ?? { fresh: 0, at: 0 }
    m.set(k, { fresh: h.fresh + (at > seen ? 1 : 0), at: Math.max(h.at, at) })
  }
  for (const row of feed.rows) {
    if (row.uid) add(players, 'u:' + row.uid, row.at)
    add(players, 'b:' + row.buildId, row.at)
    add(boards, row.resonatorId, row.at)
  }
  return { players, boards }
}
export const playerUploads = (m: Map<string, PinUploads>, p: PinnedPlayer): PinUploads | null => (p.uid ? m.get('u:' + p.uid) : null) ?? m.get('b:' + p.buildId) ?? null

export function PinnedList({ feed, onClose }: { feed: FeedResponse | null; onClose: () => void }) {
  const ctx = useScope()
  const pins = usePins()
  const [tab, setTab] = useLbPref('pinned', 'tab')
  const [q, setQ] = useState('')
  // without the feed, the list sorts only by name
  const [chosen, setOrder] = useLbPref('pinned', 'order')
  const order = feed ? chosen : 'az'
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [tab])
  const uploads = useMemo(() => uploadsByPin(feed), [feed])
  const term = q.trim().toLowerCase()
  const go = (path: string) => { onClose(); ctx.go(path) }
  // a pin's menu: open (closing the list), a new tab, its link, unpin
  const links = useLinkAct()
  const act = { ...links, go }

  const players = useMemo(() => {
    const list = pins.players.filter((p) => !term || p.name.toLowerCase().includes(term) || (p.uid ?? '').includes(term.replace(/\s/g, '')))
      .map((p) => ({ p, h: playerUploads(uploads.players, p) }))
    return order === 'az' || !feed ? list.sort((a, b) => a.p.name.localeCompare(b.p.name))
      : list.sort((a, b) => (b.h?.fresh ? 1 : 0) - (a.h?.fresh ? 1 : 0) || (b.h?.at ?? 0) - (a.h?.at ?? 0) || a.p.name.localeCompare(b.p.name))
  }, [pins.players, term, uploads, order, feed])
  const fresh = players.filter((x) => x.h?.fresh)
  const rest = order === 'new' && feed ? players.filter((x) => !x.h?.fresh) : players

  const mine = rankedOf(ctx.mine)
  const boards = pins.boards.filter((id) => !term || resName(id).toLowerCase().includes(term))
  const totals = new Map((ctx.boards?.boards ?? []).map((b) => [b.resonatorId, b.total]))

  const prow = ({ p, h }: { p: PinnedPlayer; h: PinUploads | null }) => (
    <ContextTrigger asChild ownsLinks key={p.uid ?? p.buildId} ariaLabel={`${p.name} actions`}
      getItems={() => playerEntries(p, ctx.playerTo(p), true, { ...act, pin: togglePlayerPin })}>
    <div className="pr" role="button" tabIndex={0} onClick={() => go(ctx.playerTo(p))}
      onKeyDown={(event) => { if (event.key === 'Enter') go(ctx.playerTo(p)) }}>
      <span className="mono">{initialOf(p.name)}</span>
      <span className="pr-n">{p.name}{p.uid ? <small>UID {p.uid}</small> : null}</span>
      <span className="pr-r">
        {h?.fresh ? <span className="nw">{h.fresh} new</span> : null}
        {p.faces.slice(0, 3).map((id) => <img key={id} src={resThumb(id)} alt={resName(id)} title={resName(id)} decoding="async" />)}
        {h ? <span>{agoLong(h.at)}</span> : null}
        <i role="button" className="unp" aria-label={`Unpin ${p.name}`} title="Unpin" onClick={(event) => { event.stopPropagation(); togglePlayerPin(p) }}><X size={10} strokeWidth={2.4} /></i>
      </span>
    </div>
    </ContextTrigger>
  )

  return (
    <div className="bpop on" role="dialog" aria-label="Pinned">
      <div className="bpop-h">
        <h2 className="k-ttl">Pinned</h2>
        <div className="flt">
          <button className={tab === 'players' ? 'on' : ''} onClick={() => setTab('players')}>Players {pins.players.length}</button>
          <button className={tab === 'boards' ? 'on' : ''} onClick={() => setTab('boards')}>Boards {pins.boards.length}</button>
        </div>
      </div>
      <label className="fld"><Search size={12} strokeWidth={2.4} />
        <input ref={input} value={q} onChange={(event) => setQ(event.target.value)} autoComplete="off"
          placeholder={tab === 'players' ? `Filter ${plural(pins.players.length, 'player')}` : `Filter ${plural(pins.boards.length, 'board')}`}
          aria-label="Filter pins" onKeyDown={(event) => { if (event.key === 'Escape') onClose() }} />
      </label>
      {tab === 'players' && feed ? (
        <div className="bpop-tools"><div className="flt"><span>Order</span>
          <button className={order === 'new' ? 'on' : ''} onClick={() => setOrder('new')}>Latest upload</button>
          <button className={order === 'az' ? 'on' : ''} onClick={() => setOrder('az')}>A to Z</button>
        </div></div>
      ) : null}
      <div className="bpop-l">
        {tab === 'players'
          ? !pins.players.length ? <div className="empty">no pinned players yet</div>
            : !players.length ? <div className="empty">nothing matches "{q.trim()}"</div>
            : <>
              {order === 'new' && fresh.length ? <><h6>New builds <b>{fresh.length}</b></h6>{fresh.map(prow)}</> : null}
              {order === 'new' && fresh.length && rest.length ? <h6>Earlier</h6> : null}
              {rest.map(prow)}
            </>
          : !pins.boards.length ? <div className="empty">no pinned boards yet</div>
            : !boards.length ? <div className="empty">nothing matches "{q.trim()}"</div>
            : boards.map((id) => {
              const b = mine.find((x) => x.resonatorId === id), h = uploads.boards.get(id), total = totals.get(id) ?? 0
              return (
                <ContextTrigger asChild ownsLinks key={id} ariaLabel={`${resName(id)} actions`}
                  getItems={() => boardEntries(id, true, { ...act, pin: toggleBoardPin })}>
                <div className="pr" role="button" tabIndex={0} onClick={() => go(boardPath(id))} onKeyDown={(event) => { if (event.key === 'Enter') go(boardPath(id)) }}>
                  <img src={boardThumb(id)} alt="" decoding="async" />
                  <span className="pr-n">{resName(id)}<small>{plural(total, 'build')}</small></span>
                  <span className="pr-r">
                    {h?.fresh ? <span className="nw">{h.fresh} new</span> : null}
                    {b ? <span>you, top {share(b.rank, Math.max(b.total, total))}%</span> : null}
                    <i role="button" className="unp" aria-label={`Unpin ${resName(id)}`} title="Unpin" onClick={(event) => { event.stopPropagation(); toggleBoardPin(id) }}><X size={10} strokeWidth={2.4} /></i>
                  </span>
                </div>
                </ContextTrigger>
              )
            })}
      </div>
      <div className="bpop-f">
        {feed ? <><span>{fresh.length ? `${plural(fresh.length, 'player')} uploaded since you last looked` : 'nothing new since you last looked'}</span>
          <button onClick={() => go(`${LB}?kind=pins`)}>Show their builds</button></>
          : <span>your pins live in this browser</span>}
      </div>
    </div>
  )
}
