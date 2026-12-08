/*
  Author: Runor Ewhro
  description: state shared by the app chrome and the leaderboard, light enough
               for every page: the submit sheet (opened from the header, U, or a
               card link pasted anywhere), the questions dialogue that opens
               from beside the submit bar, the tracked sent cards, the signed-in
               viewer (for the inbox bell). short reports go to the app's
               toasts.
*/

import { useSyncExternalStore } from 'react'
import { QueryObserver } from '@tanstack/react-query'
import type { CardStatusResponse, MeResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { useTstStr } from '@/shared/util/toastStore'
import { restoreMe } from '../api/persist'
import { invalidateLb, invalidateSettled, lbKeys, lbq } from '../api/queries'

export interface SentCard {
  status: CardStatusResponse
  duplicate: boolean
  sentAt: number
}

interface ChromeState {
  // the submit sheet is open; `prefill` is a link pasted to open it
  open: boolean
  prefill: string | null
  // the questions dialogue is open (it takes the submit bar's place, so only one of the two is open)
  ask: boolean
  // the first-visit read: the questions stay open until every answer is read, and the submit sheet waits
  held: boolean
  sent: SentCard[]
  me: MeResponse | null
  // the service has answered who is signed in at least once
  known: boolean
}

let state: ChromeState = { open: false, prefill: null, ask: false, held: false, sent: [], me: null, known: false }
const listeners = new Set<() => void>()
const set = (patch: Partial<ChromeState>) => { state = { ...state, ...patch }; listeners.forEach((fn) => fn()) }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

export function useLbChrome<T>(pick: (s: ChromeState) => T): T {
  return useSyncExternalStore(subscribe, () => pick(state))
}

export const openSubmit = (prefill: string | null = null) => { if (!state.held) set({ open: true, prefill, ask: false }) }
export const closeSubmit = () => set({ open: false, prefill: null })
export const openAsk = () => set({ ask: true, open: false, prefill: null })
export const closeAsk = () => { if (!state.held) set({ ask: false }) }
export const holdAsk = () => set({ ask: true, held: true, open: false, prefill: null })
export const releaseAsk = () => set({ held: false })
export const askHeld = () => state.held
// leaving the leaderboard ends the dialogue, held or not; an unfinished read is held again next visit
export const leaveAsk = () => set({ ask: false, held: false })
// a short report in the app's toast corner
export function notify(text: string, bad = false) {
  useTstStr.getState().show({ content: text, variant: bad ? 'error' : 'success' })
}
// stack size: the newest ten (one full submission), with three shown until expanded
const STACK = 10
// cards sent together, listed in the order they were sent, above the ones already in the stack
export const addSent = (...cards: SentCard[]) => {
  const ids = new Set(cards.map((c) => c.status.cardId))
  set({ sent: [...cards, ...state.sent.filter((c) => !ids.has(c.status.cardId))].slice(0, STACK) })
}
export const dropSent = (cardId: string) => set({ sent: state.sent.filter((c) => c.status.cardId !== cardId) })
// a followed card was read or scored: the reads it can change refetch where they show (queries.ts invalidateSettled)
export const noteSettled = (buildId?: string) => { void invalidateSettled(buildId) }
// the viewer changed (signed in or out, claimed a uid): reload what depends on them, the viewer first
export const noteViewerChanged = async () => {
  await refreshMe()
  void invalidateLb()
}

// the viewer as the chrome and the pages render it: not answered yet, signed out (a 401), or signed in
export type Session = 'unknown' | 'out' | 'in'
export const sessionOf = (s: Pick<ChromeState, 'me' | 'known'>): Session => !s.known ? 'unknown' : s.me ? 'in' : 'out'

// the signed-in viewer and unread count: the single /me observer shared by every page and the header, watching
// lbq.me. only a 401 means signed out; other failures leave the last data, and before the first response it retries
// every few seconds, so a slow service never shows a signed-in viewer "Sign in"
let watching: QueryObserver<MeResponse | null, Error, MeResponse | null, MeResponse | null, ReturnType<typeof lbKeys.me>> | null = null
// how often the header refetches the signed-in viewer while the tab is in view (for the unread count): each minute on
// the leaderboard, less often elsewhere in the app. a signed-out viewer is asked again only when the tab is shown
// again or this tab signs in. a refetch on focus waits until the last answer is this old
const LOOK_EVERY_MS = 60_000
const LOOK_AWAY_MS = 5 * 60_000
const FOCUS_AFTER_MS = 30_000
let onBoards = false
const lookEvery = (data: MeResponse | null | undefined) => data ? (onBoards ? LOOK_EVERY_MS : LOOK_AWAY_MS) : false
// starts the /me observer (from the header on every page): fetches now, then on its own schedule
export function watchMe() {
  if (watching) return
  restoreMe()
  const observer = new QueryObserver(queryClient, { ...lbq.me(), staleTime: FOCUS_AFTER_MS, refetchInterval: (query) => lookEvery(query.state.data) })
  watching = observer
  const apply = (data: MeResponse | null | undefined) => {
    if (data !== undefined && (data !== state.me || !state.known)) set({ me: data, known: true })
  }
  observer.subscribe((result) => apply(result.data))
  // render the header from the stored response of the last visit until the live response replaces it
  apply(observer.getCurrentResult().data)
}

// the leaderboard is open (or closed): the signed-in viewer is looked at more often while it is
export function setOnBoards(on: boolean) {
  if (onBoards === on) return
  onBoards = on
  // the observer reads its interval again
  watching?.setOptions({ ...watching.options })
}

// refetches the viewer now (after a write that changed it, or when the tab is shown again)
export async function refreshMe(): Promise<void> {
  watchMe()
  await queryClient.refetchQueries({ queryKey: lbKeys.me(), exact: true }).catch(() => undefined)
}

// a kuro card address, the same in discord's media proxy, or a card's 40-character file name
const CARD_TEXT = /kurogames-global\.com\/back\/|^\s*<?https:\/\/images-ext-\d+\.discordapp\.net\/.*kurogames|^\s*[0-9a-f]{40}(?:\s*\(\d{1,3}\))?(?:\.(?:jpe?g|png|webp))?\s*$/i
export const looksLikeCard = (text: string) => text.length <= 2048 && CARD_TEXT.test(text)

// public words (the profile, card looks) are the signed-in account's
export const canWrite = (me: MeResponse | null) => Boolean(me?.account)

// whether the session has this uid (linked to the account, or claimed in this browser), making its builds the
// viewer's
export const ownsUid = (me: MeResponse | null | undefined, uid: string | null | undefined) =>
  Boolean(uid && me?.uids.some((row) => row.uid === uid))
