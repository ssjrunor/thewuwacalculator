/*
  Author: Runor Ewhro
  description: the context menus of a build, a player and a board, on the app's menu. the builders take the viewer's
               state (pins, saves, ownership) as plain values, which the hook reads when a menu opens.
*/

import { useEffect, useMemo, useRef } from 'react'
import { useMenuContributions } from '@/application/context-menu/AppContextMenu'
import { ArrowUpRight, Bookmark, BookmarkCheck, ChevronsDownUp, ChevronsUpDown, ExternalLink, Eye, EyeOff, Flag, Link2, Pin, PinOff, Trash2, Trophy, UserRound } from 'lucide-react'
import type { MenuEntry } from '@/shared/ui/CtxMenu.tsx'
import { messages, notify } from '../core/toasts'
import { resName } from '../core/game'
import { boardPath, buildPath, playerPath } from '../core/routes'
import { type Row } from '../core/rows'
import { boardPinned, getPins, playerPinned, toggleBoardPin, togglePlayerPin, type PinnedPlayer } from '../viewer/pins'
import { playerName } from '../core/text'
import { useScope } from '../core/scope'
import { savedNow, useBuildActions, type BuildTarget } from './actions'

const icon = (Glyph: typeof Link2) => <Glyph size="1em" />

export interface LinkAct {
  go: (path: string) => void
  newTab: (path: string) => void
  copy: (path: string) => void
}

// open here, open in a new tab and copy the address. each entry has its own glyph, which allows the app's icon-only
// menu (CtxMenu getRailKind)
export function linkEntries(id: string, path: string, a: LinkAct, open: string | null = 'Open', openIcon: typeof Link2 = ArrowUpRight): MenuEntry[] {
  return [
    ...(open ? [{ id: `${id}:open`, label: open, icon: icon(openIcon), onSelect: () => a.go(path) }] : []),
    { id: `${id}:tab`, label: 'Open in new tab', icon: icon(ExternalLink), onSelect: () => a.newTab(path) },
    { id: `${id}:copy`, label: 'Copy link', icon: icon(Link2), onSelect: () => a.copy(path) },
  ]
}

interface PlayerAct extends LinkAct { pin: (p: PinnedPlayer) => void }

// a player: their profile (`to` is its path for this viewer, /me for their own) and their pin
export function playerEntries(p: PinnedPlayer & { anonymous?: boolean }, to: string, pinned: boolean, a: PlayerAct, open = 'Open profile'): MenuEntry[] {
  // an anonymous player has no profile to open or pin
  if (p.anonymous) return []
  return [
    ...linkEntries(`player:${p.uid ?? p.buildId}`, playerPath(p), { ...a, go: () => a.go(to) }, open, UserRound),
    { id: `player:${p.uid ?? p.buildId}:pin`, label: pinned ? 'Unpin player' : 'Pin player', icon: icon(pinned ? PinOff : Pin), onSelect: () => a.pin(p) },
  ]
}

interface BoardAct extends LinkAct { pin: (resonatorId: string) => void }

export function boardEntries(resonatorId: string, pinned: boolean, a: BoardAct, open: string | null = 'Open board'): MenuEntry[] {
  return [
    ...linkEntries(`board:${resonatorId}`, boardPath(resonatorId), a, open, Trophy),
    { id: `board:${resonatorId}:pin`, label: pinned ? 'Unpin board' : 'Pin board', icon: icon(pinned ? PinOff : Pin), onSelect: () => a.pin(resonatorId) },
  ]
}

interface BuildMenuOpts {
  // the row is open
  open: boolean
  // whether the viewer owns the build
  mine: boolean
  // one player's own list, without a player section
  self?: boolean
  // the row represents its board (the boards index), and opens the board
  opensBoard?: boolean
  // a list spanning boards adds a section for the board
  res?: boolean
}

export interface BuildState {
  // null when the saved state is unknown
  saved: boolean | null
  playerPinned: boolean
  boardPinned: boolean
}

export interface BuildAct extends LinkAct {
  toggle: (buildId: string) => void
  playerTo: (who: { uid: string | null; buildId: string; slug?: string }) => string
  pinPlayer: (p: PinnedPlayer) => void
  pinBoard: (resonatorId: string) => void
  save: (b: BuildTarget) => void
  report: (b: BuildTarget) => void
  hide: (buildId: string, hidden: boolean) => void
  remove: (b: BuildTarget) => void
}

const pinnedPlayerOf = (x: Row): PinnedPlayer & { anonymous?: boolean } => ({
  uid: x.uid, buildId: x.buildId, ...(x.slug ? { slug: x.slug } : {}), name: x.name ?? playerName(x), faces: [x.formId],
  ...(x.anonymous ? { anonymous: true } : {}),
})

// the menu of a build row: the build, its player and board as submenus, then the viewer's actions on it
export function buildEntries(x: Row, o: BuildMenuOpts, s: BuildState, a: BuildAct): MenuEntry[] {
  const target: BuildTarget = { buildId: x.buildId, resonatorId: x.resonatorId, formId: x.formId, uid: x.uid, name: x.name, anonymous: x.anonymous }
  // a hidden or unverified build has no address to share, because only its owner can open it
  const shared = !x.hidden && x.verified !== false
  const head: MenuEntry[] = o.opensBoard
    ? boardEntries(x.resonatorId, s.boardPinned, { ...a, pin: a.pinBoard, go: () => a.toggle(x.buildId) })
    : [
      { id: 'build:toggle', label: o.open ? 'Close build' : 'Open build', icon: icon(o.open ? ChevronsDownUp : ChevronsUpDown), onSelect: () => a.toggle(x.buildId) },
      ...(shared ? linkEntries('build', buildPath(x.buildId), a, null) : []),
    ]
  const player = o.self ? [] : playerEntries(pinnedPlayerOf(x), a.playerTo(x), s.playerPinned, { ...a, pin: a.pinPlayer })
  const people: MenuEntry[] = [
    // names have no glyph, so a menu with them shows labels
    ...(player.length ? [{ id: 'build:player', label: playerName(x), submenu: player }] : []),
    ...(o.res && !o.opensBoard ? [{ id: 'build:board', label: resName(x.resonatorId), submenu: boardEntries(x.resonatorId, s.boardPinned, { ...a, pin: a.pinBoard }) }] : []),
  ]
  const tools: MenuEntry[] = o.opensBoard ? [] : o.mine ? [
    { id: 'build:hide', label: x.hidden ? 'Show to everyone' : 'Hide from everyone', icon: icon(x.hidden ? Eye : EyeOff), onSelect: () => a.hide(x.buildId, Boolean(x.hidden)) },
    { id: 'build:delete', label: 'Delete', icon: icon(Trash2), danger: true, onSelect: () => a.remove(target) },
  ] : [
    { id: 'build:save', label: s.saved ? 'Unsave' : 'Save', icon: icon(s.saved ? BookmarkCheck : Bookmark), onSelect: () => a.save(target) },
    { id: 'build:report', label: 'Report', icon: icon(Flag), onSelect: () => a.report(target) },
  ]
  return [...head, { type: 'separator' }, ...people, { type: 'separator' }, ...tools]
}

// the page's link actions: open inside the leaderboard, in a new tab, or copy the full address
export function useLinkAct(): LinkAct {
  const { go } = useScope()
  return useMemo(() => ({
    go,
    newTab: (path) => { window.open(`${location.origin}${path}`, '_blank', 'noopener') },
    copy: (path) => {
      const done = navigator.clipboard?.writeText(`${location.origin}${path}`)
      if (!done) { notify(messages.copyFailed, true); return }
      done.then(() => notify(messages.linkCopied), () => notify(messages.copyFailed, true))
    },
  }), [go])
}

// the menus for leaderboard objects, as ContextTrigger getItems; each reads pins and saves as it opens
export function useLbMenu() {
  const { playerTo } = useScope()
  const links = useLinkAct()
  const act = useBuildActions()
  return useMemo(() => {
    const buildAct: BuildAct = {
      ...links, playerTo, pinPlayer: togglePlayerPin, pinBoard: toggleBoardPin, toggle: () => undefined,
      save: (b) => { void act.save(b) }, report: act.report, hide: act.hide, remove: act.remove,
    }
    return {
      build: (x: Row, o: BuildMenuOpts, toggle: (buildId: string) => void): MenuEntry[] => {
        const pins = getPins()
        return buildEntries(x, o, {
          saved: savedNow(x.buildId, act.signedIn),
          playerPinned: playerPinned(pins, x),
          boardPinned: boardPinned(pins, x.resonatorId),
        }, { ...buildAct, toggle })
      },
      player: (p: PinnedPlayer & { anonymous?: boolean }, open?: string): MenuEntry[] =>
        playerEntries(p, playerTo(p), playerPinned(getPins(), p), { ...links, pin: togglePlayerPin }, open),
      board: (resonatorId: string, open?: string | null): MenuEntry[] =>
        boardEntries(resonatorId, boardPinned(getPins(), resonatorId), { ...links, pin: toggleBoardPin }, open),
      links,
    }
  }, [act, links, playerTo])
}

// a page's own entries on the app's background menu, before the route's; `entries` is called when the menu opens
export function PageMenu({ entries }: { entries: (links: LinkAct) => MenuEntry[] }) {
  const links = useLinkAct()
  const latest = useRef(entries)
  useEffect(() => { latest.current = entries })
  // groups are sorted by name, which puts this one before the route's own entries ('app')
  const list = useMemo(() => [{ id: 'lb-page', group: 'a-page', build: () => latest.current(links) }], [links])
  useMenuContributions('app.background', list)
  return null
}
