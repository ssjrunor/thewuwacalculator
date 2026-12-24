/*
  Author: Runor Ewhro
  description: the signed-in viewer for every page of the app: one /me observer shared by the header and every
               feature, the viewer's account and uids, and a curator's acting session.
*/

import { QueryObserver } from '@tanstack/react-query'
import type { ActRequest, MeResponse } from '@/domain/app/api'
import { queryClient } from '@/shared/lib/queryClient'
import { createStore, useStore } from '@/shared/lib/externalStore'
import { appApi } from '@/application/server/api'
import { appKeys, appq } from '@/application/server/queries'
import { invalidateServerReads, invalidateViewerReads } from '@/application/server/reads'
import { restoreMe } from './persistMe'

// whether the viewer is known yet, and signed in or out
export type Session = 'unknown' | 'out' | 'in'

interface SessionState {
  me: MeResponse | null
  // whether the server has responded with the session at least once
  known: boolean
}

const session = createStore<SessionState>({ me: null, known: false })

export const sessionOf = (s: SessionState): Session => !s.known ? 'unknown' : s.me ? 'in' : 'out'

export const useSession = <T>(pick: (s: SessionState) => T): T => useStore(session, pick)

// the viewer changed (signed in or out, claimed a uid): reload the data that depends on them, the viewer first
export async function viewerChanged(): Promise<void> {
  await refreshMe()
  void invalidateServerReads()
}

// the signed-in viewer and unread count, from one /me observer on appq.me shared by every page and the header. only a
// 401 means signed out; after other failures the last data stays, and without a first response it retries every few
// seconds, so a slow server does not show "Sign in" to a signed-in viewer
let watching: QueryObserver<MeResponse | null, Error, MeResponse | null, MeResponse | null, ReturnType<typeof appKeys.me>> | null = null
// the header's refetch interval for the unread count while the tab is in view: each minute while a feature that shows
// it changing is open, longer elsewhere. a signed-out viewer is refetched only when the tab is shown again or this tab
// signs in, and a focus refetch requires the last response to be this old
const OPEN_REFETCH_MS = 60_000
const CLOSED_REFETCH_MS = 5 * 60_000
const FOCUS_AFTER_MS = 30_000
let often = false
const refetchEvery = (data: MeResponse | null | undefined) => data ? (often ? OPEN_REFETCH_MS : CLOSED_REFETCH_MS) : false

const viewerOf = (me: MeResponse) => JSON.stringify([me.uids, me.account])

// starts the /me observer, from the header on every page: fetches immediately, then on its interval
export function watchMe() {
  if (watching) return
  restoreMe()
  const observer = new QueryObserver(queryClient, { ...appq.me(), staleTime: FOCUS_AFTER_MS, refetchInterval: (query) => refetchEvery(query.state.data) })
  watching = observer
  const apply = (data: MeResponse | null | undefined) => {
    const was = session.get()
    if (data === undefined || (data === was.me && was.known)) return
    // the viewer changed (a staff action, a decided appeal, new inbox items): refetch their private reads. the session's
    // end changes on every read, so it is excluded from the comparison
    if (was.known && was.me && data && viewerOf(was.me) !== viewerOf(data)) void invalidateViewerReads()
    session.set({ me: data, known: true })
  }
  observer.subscribe((result) => apply(result.data))
  // render the stored response of the last visit until the live one loads
  apply(observer.getCurrentResult().data)
}

// sets whether the viewer is refetched often, while a feature that changes the unread count is open
export function setViewerOften(on: boolean) {
  if (often === on) return
  often = on
  // make the observer read its interval again
  watching?.setOptions({ ...watching.options })
}

// refetches the viewer, after a write that changed it or when the tab is shown again
export async function refreshMe(): Promise<void> {
  watchMe()
  await queryClient.refetchQueries({ queryKey: appKeys.me(), exact: true }).catch(() => undefined)
}

// starts acting as an account or uid: the server returns an address, opened as a page, which passes cloudflare access
// and redirects to `back` with act=on
export async function startActing(target: Omit<ActRequest, 'return'>, back: string): Promise<void> {
  const { go } = await appApi.staff.act({ ...target, return: back })
  window.location.assign(go)
}

// ends the acting session and reloads the curator as the viewer
export async function stopActing(): Promise<void> {
  await appApi.endActing()
  await viewerChanged()
}

// the signed-in account's public text (the profile, looks)
export const canWrite = (me: MeResponse | null) => Boolean(me?.account)

// whether the session has this uid (linked to the account, or claimed in this browser)
export const ownsUid = (me: MeResponse | null | undefined, uid: string | null | undefined) =>
  Boolean(uid && me?.uids.some((row) => row.uid === uid))

// whether a person is the viewer: by their account's address first, then by one of the viewer's uids
export const ownsPlayer = (me: MeResponse | null | undefined, who: { uid?: string | null; slug?: string }) =>
  Boolean(who.slug && me?.account?.slug === who.slug) || ownsUid(me, who.uid)
