/*
  Author: Runor Ewhro
  description: the viewer's pinned boards and players. signed in, pins are the account's follows, with a local copy
               for the first render; signed out, they are stored in this browser and merged into the account at the
               next sign-in.
*/

import type { FollowsResponse } from '@/domain/leaderboard/api'
import { lbApi } from '../core/api/client'
import { readLocal, writeLocal } from '../core/local'
import { createStore, useStore } from '../core/store'
import { playerName } from '../core/text'
import { invalidate, lbKeys } from '../core/api/queries'

export interface PinnedPlayer {
  // null when the player hides their uid, who is then identified by the build
  uid: string | null
  buildId: string
  // their account's address, when they have one
  slug?: string
  name: string
  // resonators of their best builds
  faces: string[]
}

export interface Pins {
  boards: string[]
  players: PinnedPlayer[]
}

const KEY = 'lb-pins-v1'
// set when a pin changes with no account; those pins merge into the next signed-in account
const LOCAL_EDITS = 'lb-pins-local-edits'
// accounts with this browser's pins merged, which limits merging to once per account
const MERGED = 'lb-pins-merged'
const EMPTY: Pins = { boards: [], players: [] }
const stored = readLocal<Pins | null>(KEY, null)
const pins = createStore<Pins>(stored && Array.isArray(stored.boards) && Array.isArray(stored.players) ? stored : EMPTY)
// the account with the pins; null while signed out or unknown
let account: string | null = null

function write(next: Pins) {
  writeLocal(KEY, next)
  pins.set(() => next)
}

const fromAccount = (r: FollowsResponse): Pins => ({
  boards: r.boards,
  players: r.players.map((p) => ({ uid: p.uid, buildId: p.buildId ?? '', ...(p.slug ? { slug: p.slug } : {}), name: playerName({ name: p.name }), faces: p.faces })),
})

const samePlayer = (a: PinnedPlayer, b: { uid: string | null; buildId: string }) => (a.uid && a.uid === b.uid) || a.buildId === b.buildId
const refOf = (p: { uid: string | null; buildId: string }) => p.uid ?? p.buildId

export const usePins = (): Pins => useStore(pins, undefined, () => EMPTY)

// the current pins, for code that reads them once (a menu opening)
export const getPins = (): Pins => pins.get()

// whether pins are stored on an account, where they count toward "pinned by"
export const pinsOnAccount = () => account != null

// handles a new session account: reads its pins and merges this browser's once. while a curator acts as the account
// (`acting`), nothing is merged
export async function syncPins(accountId: string | null, { acting = false }: { acting?: boolean } = {}): Promise<void> {
  if (accountId === account) return
  account = accountId
  if (!accountId) return
  if (acting) {
    try {
      const r = await lbApi.pins()
      if (account === accountId) write(fromAccount(r))
    } catch { /* the local copy is used until the service responds */ }
    return
  }
  const merged = readLocal<string[]>(MERGED, [])
  const merge = readLocal<boolean>(LOCAL_EDITS, false) || !merged.includes(accountId)
  try {
    const here = pins.get()
    const r = merge && (here.boards.length || here.players.length)
      ? await lbApi.importPins({ boards: here.boards, players: here.players.map((p) => ({ uid: p.uid, buildId: p.buildId })) })
      : await lbApi.pins()
    if (account !== accountId) return
    writeLocal(MERGED, [...merged.filter((id) => id !== accountId), accountId].slice(-8))
    writeLocal(LOCAL_EDITS, false)
    write(fromAccount(r))
  } catch { /* the local copy is used until the service responds */ }
}

// change a pin locally at once, then on the account; the account's response replaces the local pins, and a refusal
// reverts the change
function change(next: Pins, send: () => Promise<FollowsResponse>) {
  const before = pins.get()
  write(next)
  if (!account) { writeLocal(LOCAL_EDITS, true); return }
  const held = account
  send().then((r) => {
    if (account !== held) return
    write(fromAccount(r))
    // a pin counts toward the player's "pinned by" and adds their uploads to the feed
    void invalidate(lbKeys.every('player-social'), lbKeys.feed(held))
  }, () => { if (account === held) write(before) })
}

export const boardPinned = (of: Pins, resonatorId: string) => of.boards.includes(resonatorId)
export const playerPinned = (of: Pins, who: { uid: string | null; buildId: string }) => of.players.some((p) => samePlayer(p, who))

export function toggleBoardPin(resonatorId: string) {
  const now = pins.get(), on = now.boards.includes(resonatorId)
  change({ ...now, boards: on ? now.boards.filter((id) => id !== resonatorId) : [...now.boards, resonatorId] },
    () => on ? lbApi.unpinBoard(resonatorId) : lbApi.pinBoard(resonatorId))
}

export function togglePlayerPin(player: PinnedPlayer) {
  const now = pins.get(), on = now.players.some((p) => samePlayer(p, player))
  change({ ...now, players: on ? now.players.filter((p) => !samePlayer(p, player)) : [...now.players, player] },
    () => on ? lbApi.unpinPlayer(refOf(player)) : lbApi.pinPlayer(refOf(player)))
}
