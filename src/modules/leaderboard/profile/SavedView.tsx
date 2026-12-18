/*
  Author: Runor Ewhro
  description: the viewer's saved builds, newest first: the account's, or this browser's while signed out.
*/

import { useQueries, useQuery } from '@tanstack/react-query'
import { BookmarkX, X } from 'lucide-react'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import type { BookmarksResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { lbKeys, lbq } from '../core/api/queries'
import { errorText } from '../core/errors'
import { grp, initialOf, monthDay, pct1, playerName } from '../core/text'
import { resName, scoreInk, wpnOf, resThumb } from '../core/game'
import { useScope } from '../core/scope'
import { boardPath, buildPath } from '../core/routes'
import { formOf } from '../core/rows'
import { dropLocalSave, useLocalSaves } from '../viewer/saves'
import { linkEntries, useLinkAct } from '../menus/menus'
import { failed } from '../core/toasts'

type Saved = BookmarksResponse['builds'][number]
// read scores for the first rows only; the others load theirs when opened
const SCORED = 40

export function SavedView({ local = false }: { local?: boolean }) {
  const { go, playerTo } = useScope()
  const links = useLinkAct()
  const saved = useQuery({ ...lbq.bookmarks(), enabled: !local })
  const here = useLocalSaves()
  const list = local ? here : saved.data?.builds ?? null
  const error = saved.error
  // load the first rows' scores separately, each by its build's key
  const details = useQueries({ queries: (list ?? []).slice(0, SCORED).map((b) => lbq.build(b.buildId)) })
  const detail = Object.fromEntries((list ?? []).slice(0, SCORED).map((b, index) => [b.buildId, details[index]?.data]))

  // a build opens on its player's profile, or on its board for an anonymous player, who has no profile
  const target = (b: Saved) => b.player.anonymous ? boardPath(b.resonatorId) : `${playerTo({ uid: b.player.uid, buildId: b.buildId, slug: b.player.slug })}?build=${b.buildId}`

  // remove the row at once and restore it when the unsave is refused
  const drop = (b: Saved) => {
    if (local) { dropLocalSave(b.buildId); return }
    const edit = (change: (builds: Saved[]) => Saved[]) =>
      queryClient.setQueryData<BookmarksResponse>(lbKeys.bookmarks(), (r) => r ? { ...r, builds: change(r.builds) } : r)
    edit((builds) => builds.filter((x) => x.buildId !== b.buildId))
    lbApi.unsave(b.buildId).catch((e: unknown) => { failed(e); edit((builds) => [b, ...builds]) })
  }

  // a saved build's menu: open it, copy its share address, and unsave
  const items = (b: Saved) => [
    ...linkEntries(`saved:${b.buildId}`, buildPath(b.buildId), { ...links, go: () => go(target(b)) }),
    { type: 'separator' as const },
    { id: `saved:${b.buildId}:drop`, label: 'Remove from saved', icon: <BookmarkX size="1em" />, onSelect: () => drop(b) },
  ]

  if (error && !list) return <div className="empty">{errorText(error)}</div>
  if (!list) return <div className="empty">loading...</div>
  if (!list.length) return <div className="empty">nothing saved yet</div>

  return (
    <div className="svv">
      {local ? <p className="svv-here">these live in this browser only</p> : null}
      <div className="svv-hd"><span>Player</span><span>Resonator</span><span>Weapon</span><span>Saved</span><span>Score</span><span /></div>
      {list.map((b) => {
        const d = detail[b.buildId]
        const weaponId = d?.best?.scenario.weaponId ?? d?.snapshot.weapon.id
        const w = weaponId ? wpnOf(weaponId) : null
        return (
          <ContextTrigger asChild ownsLinks key={b.buildId} ariaLabel="Saved build actions" getItems={() => items(b)}>
          <div className="svv-r" role="button" tabIndex={0}
            onClick={() => go(target(b))}
            onKeyDown={(event) => { if (event.key === 'Enter') go(target(b)) }}>
            <span className="svv-pl"><span className="mono">{initialOf(b.player.anonymous ? null : b.player.name)}</span>{playerName(b.player)}</span>
            <span className="svv-res"><img src={resThumb(formOf(b))} alt="" decoding="async" />{resName(b.resonatorId)}
              {d?.best?.rank != null ? <small>#{grp(d.best.rank)}{d.best.total ? `/${grp(d.best.total)}` : ''}</small> : null}</span>
            <span className="svv-w">{w?.icon ? <img src={w.icon} alt="" title={w.name} /> : null}</span>
            <span className="svv-at">{monthDay(b.at)}</span>
            <span className="svv-sc">{d?.best?.score != null ? <b style={scoreInk(d.best.score)}>{pct1(d.best.score)}</b> : '-'}</span>
            <button type="button" className="svv-x" aria-label="Remove from saved" title="Remove" onClick={(event) => { event.stopPropagation(); drop(b) }}><X aria-hidden="true" /></button>
          </div>
          </ContextTrigger>
        )
      })}
    </div>
  )
}
