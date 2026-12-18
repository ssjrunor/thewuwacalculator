/*
  Author: Runor Ewhro
  description: the page navigation's finder: a board by name, a player seen this session by name, slug or uid, or a
               full uid. / focuses it.
*/

import { useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { resName, boardThumb } from '../core/game'
import { boardPath, LB, playerPath } from '../core/routes'
import { useScope } from '../core/scope'
import { seenPlayers } from '../core/seen'
import { initialOf, playerName, plural } from '../core/text'
import { useKeys } from '../core/dom'

export function Finder() {
  const { boards, go } = useScope()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useKeys((event) => { if (event.key === '/') { event.preventDefault(); input.current?.focus() } })
  const term = q.trim().toLowerCase()
  const digits = term.replace(/\s/g, '')
  const found = term ? (boards?.boards ?? []).filter((b) => resName(b.resonatorId).toLowerCase().includes(term)).slice(0, 4) : []
  const players = term ? [...seenPlayers.values()].filter((p) => (p.name ?? '').toLowerCase().includes(term) || (p.slug ?? '').includes(term.replace(/^@/, '')) || (p.uid ?? '').includes(digits)).slice(0, 5) : []
  const uid = /^\d{9}$/.test(digits) && !players.some((p) => p.uid === digits) ? digits : null
  const pick = (path: string) => { setQ(''); setOpen(false); input.current?.blur(); go(path) }
  const first = found[0] ? boardPath(found[0].resonatorId) : players[0] ? playerPath(players[0]) : uid ? `${LB}/player/${uid}` : null
  return (
    <div className="gfind">
      <label className="fld"><Search size={12} strokeWidth={2.4} />
        <input ref={input} value={q} placeholder="find a board, a seen player or a full UID" autoComplete="off" aria-label="find a board, a seen player or a full UID"
          onChange={(event) => { setQ(event.target.value); setOpen(true) }} onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          onKeyDown={(event) => { if (event.key === 'Enter' && first) pick(first); if (event.key === 'Escape') { setOpen(false); event.currentTarget.blur() } }} />
        <kbd>/</kbd>
      </label>
      <div className={`gres${open && term ? ' on' : ''}`}>
        {found.length ? <><h6>Boards</h6>{found.map((b, i) => (
          <button key={b.resonatorId} className={i === 0 ? 'hl' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(boardPath(b.resonatorId))}>
            <img src={boardThumb(b.resonatorId)} alt="" decoding="async" />{resName(b.resonatorId)}<small>{plural(b.total, 'build')}</small>
          </button>))}</> : null}
        {players.length ? <><h6>Players</h6>{players.map((p, i) => (
          <button key={p.uid ?? p.buildId} className={!found.length && i === 0 ? 'hl' : ''} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(playerPath(p))}>
            <span className="mono">{initialOf(p.name)}</span>{playerName(p)}{p.uid ? <small>UID {p.uid}</small> : null}
          </button>))}</> : null}
        {uid ? <><h6>UID</h6><button className={found.length + players.length ? '' : 'hl'} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(`${LB}/player/${uid}`)}>
          <span className="mono">#</span>Open player {uid}</button></> : null}
        {term && !found.length && !players.length && !uid ? <div className="none">nothing matches "{q.trim()}"</div> : null}
      </div>
    </div>
  )
}
