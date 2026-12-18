/*
  Author: Runor Ewhro
  description: the signed-in viewer for every page of the app: one /me observer shared by the header and the
               leaderboard, the viewer's uids and permissions, and a curator's acting session.
*/

import { QueryObserver } from '@tanstack/react-query'
import type { ActRequest, MeResponse } from '@/domain/leaderboard/api'
import { can } from '@/domain/leaderboard/permissions'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { restoreMe } from '../core/api/persist'
import { invalidate, invalidateLb, lbKeys, lbq } from '../core/api/queries'
import { LB } from '../core/routes'
import type { Session } from '../core/scope'
import { createStore, useStore } from '../core/store'
import { notify } from '../core/toasts'

interface SessionState {
  me: MeResponse | null
  // whether the service has responded with the session at least once
  known: boolean
}

const session = createStore<SessionState>({ me: null, known: false })

export const sessionOf = (s: SessionState): Session => !s.known ? 'unknown' : s.me ? 'in' : 'out'

export const useSession = <T>(pick: (s: SessionState) => T): T => useStore(session, pick)

// the viewer changed (signed in or out, claimed a uid): reload the data that depends on them, the viewer first
export async function viewerChanged(): Promise<void> {
  await refreshMe()
  void invalidateLb()
}

// refetch every leaderboard read after the viewer changed their own data (hid a build, saved their profile)
export function changed(message?: string) {
  void invalidateLb()
  if (message) notify(message)
}

// the signed-in viewer and unread count, from one /me observer on lbq.me shared by every page and the header. only a
// 401 means signed out; after other failures the last data stays, and without a first response it retries every few
// seconds, so a slow service does not show "Sign in" to a signed-in viewer
let watching: QueryObserver<MeResponse | null, Error, MeResponse | null, MeResponse | null, ReturnType<typeof lbKeys.me>> | null = null
// the header's refetch interval for the unread count while the tab is in view: each minute on the leaderboard, longer
// elsewhere. a signed-out viewer is refetched only when the tab is shown again or this tab signs in, and a focus
// refetch requires the last response to be this old
const OPEN_REFETCH_MS = 60_000
const CLOSED_REFETCH_MS = 5 * 60_000
const FOCUS_AFTER_MS = 30_000
let onBoards = false
const refetchEvery = (data: MeResponse | null | undefined) => data ? (onBoards ? OPEN_REFETCH_MS : CLOSED_REFETCH_MS) : false
// the viewer's private reads: their sanctions and appeals, images under review, inbox, profile and pinned feed
const VIEWER_READS = [lbKeys.sanctions(), lbKeys.media(), lbKeys.notifications(), lbKeys.myProfile(), lbKeys.every('feed')]

const viewerOf = (me: MeResponse) => JSON.stringify([me.uids, me.account])

// starts the /me observer, from the header on every page: fetches immediately, then on its interval
export function watchMe() {
  if (watching) return
  restoreMe()
  const observer = new QueryObserver(queryClient, { ...lbq.me(), staleTime: FOCUS_AFTER_MS, refetchInterval: (query) => refetchEvery(query.state.data) })
  watching = observer
  const apply = (data: MeResponse | null | undefined) => {
    const was = session.get()
    if (data === undefined || (data === was.me && was.known)) return
    // the viewer changed (a staff action, a decided appeal, new inbox items): refetch their private reads. the session's
    // end changes on every read, so it is excluded from the comparison
    if (was.known && was.me && data && viewerOf(was.me) !== viewerOf(data)) void invalidate(...VIEWER_READS)
    session.set({ me: data, known: true })
  }
  observer.subscribe((result) => apply(result.data))
  // render the stored response of the last visit until the live one loads
  apply(observer.getCurrentResult().data)
}

// sets whether the leaderboard is open, when the signed-in viewer is refetched more often
export function setOnBoards(on: boolean) {
  if (onBoards === on) return
  onBoards = on
  // make the observer read its interval again
  watching?.setOptions({ ...watching.options })
}

// refetches the viewer, after a write that changed it or when the tab is shown again
export async function refreshMe(): Promise<void> {
  watchMe()
  await queryClient.refetchQueries({ queryKey: lbKeys.me(), exact: true }).catch(() => undefined)
}

// starts acting as an account or uid: the service returns an address, opened as a page, which passes cloudflare
// access and redirects to their profile with act=on
export async function startActing(target: Omit<ActRequest, 'return'>): Promise<void> {
  const { go } = await lbApi.staff.act({ ...target, return: `${LB}/me` })
  window.location.assign(go)
}

// ends the acting session and reloads the curator as the viewer
export async function stopActing(): Promise<void> {
  await lbApi.endActing()
  await viewerChanged()
}

// staff who moderate cards skip the bot check on submissions, and not on card logins
export const skipsSubmitCheck = (me: MeResponse | null | undefined) => can(me?.account?.roles ?? [], 'cards.moderate')

// the signed-in account's public text (the profile, card looks)
export const canWrite = (me: MeResponse | null) => Boolean(me?.account)

// whether the session has this uid (linked to the account, or claimed in this browser), making its builds the
// viewer's
export const ownsUid = (me: MeResponse | null | undefined, uid: string | null | undefined) =>
  Boolean(uid && me?.uids.some((row) => row.uid === uid))

// whether a player is the viewer: by their account's address first, then by one of the viewer's uids
export const ownsPlayer = (me: MeResponse | null | undefined, who: { uid?: string | null; slug?: string }) =>
  Boolean(who.slug && me?.account?.slug === who.slug) || ownsUid(me, who.uid)
