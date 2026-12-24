/*
  Author: Runor Ewhro
  description: the account's controls in the app header: while a curator acts as someone, that account's name with the
               time left and a stop button; a feature's own tools (children); and the inbox. it starts the viewer's
               /me observer and reports the sign-in, discord and acting returns.
*/

import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Bell, VenetianMask, X } from 'lucide-react'
import type { MeResponse } from '@/domain/app/api'
import { Tooltip } from '@/shared/ui/Tooltip'
import { failed, notify } from '@/application/ui/notify'
import { accountMessages as messages } from './messages'
import { accountPlaces, discordLine, type DiscordLine } from './places'
import { stopActing, useSession, viewerChanged, watchMe } from './session'
import { useReturnParam } from './useReturnParam'

const Inbox = lazy(async () => ({ default: (await import('./Inbox')).Inbox }))

const SIGNED: Record<string, DiscordLine> = {
  ok: [messages.signedIn, false],
  denied: [messages.signInCancelled, true],
  failed: [messages.signInFailed, true],
  suspended: [messages.suspended, true],
  duplicate: [messages.signInDuplicate, true],
}

// a sign-in returning from the provider: report the result and reload the viewer; a suspended account opens its
// status
const signInResult = (result: string, params: URLSearchParams) => {
  notify(...(SIGNED[result] ?? SIGNED.failed))
  void viewerChanged()
  if (result !== 'suspended') return
  const [pathname, search] = accountPlaces().account('status').split('?')
  for (const [key, value] of new URLSearchParams(search)) params.set(key, value)
  return pathname
}

// discord linked roles returning from the connect callback: the platform's results, or a feature's role
const LINKED: Record<string, DiscordLine> = {
  no_account: [messages.discordNoAccount, true],
  denied: [messages.discordCancelled, true],
  failed: [messages.discordFailed, true],
}
const linkedResult = (result: string) => { notify(...(LINKED[result] ?? discordLine(result) ?? LINKED.failed)) }

// acting session results from its start page: act=on, or act=<error code>
const actResult = (result: string) => {
  notify(result === 'on' ? messages.actingOn : messages.actingFailed, result !== 'on')
  void viewerChanged()
}

// the account a curator is acting as, the minutes left, and the button to end it
function Acting({ me, acting }: { me: MeResponse; acting: NonNullable<MeResponse['acting']> }) {
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 20_000)
    // the server ends an expired acting session itself, so read the viewer again then
    const lapse = setTimeout(() => void viewerChanged(), Math.max(0, acting.expiresAt - Date.now()) + 1_000)
    return () => { clearInterval(tick); clearTimeout(lapse) }
  }, [acting.expiresAt])
  const name = me.account?.slug ?? me.uids[0]?.name ?? me.uids[0]?.uid ?? 'someone'
  const left = Math.max(0, Math.ceil((acting.expiresAt - now) / 60_000))
  const stop = () => {
    setBusy(true)
    stopActing().then(() => notify(messages.actingOff), failed).finally(() => setBusy(false))
  }
  return (
    <div className="lbi-act" role="status">
      <VenetianMask aria-hidden="true" />
      <span>acting as <b>{name}</b></span>
      <time>{left}m</time>
      <Tooltip content="Stop acting" placement="bottom">
        <button type="button" className="ax-g" aria-label="Stop acting" disabled={busy} onClick={stop}><X aria-hidden="true" /></button>
      </Tooltip>
    </div>
  )
}

export function AccountTools({ children }: { children?: ReactNode }) {
  const me = useSession((s) => s.me)
  const [inbox, setInbox] = useState(false)
  useReturnParam('signin', signInResult)
  useReturnParam('discord', linkedResult)
  useReturnParam('act', actResult)
  const anchor = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  // mount on first open, then remain mounted so the popup can play its exit
  const [inboxAsked, setInboxAsked] = useState(false)
  if (inbox && !inboxAsked) setInboxAsked(true)

  // the viewer, requested first on every page, then each minute in view and when the tab is shown
  useEffect(() => { watchMe() }, [])

  const unread = me?.account?.unread.notifications ?? 0

  return (
    <>
      {me?.acting ? <Acting me={me} acting={me.acting} /> : null}
      {children}
      {me?.account ? (
        <div className="lbi-at" ref={anchor}>
          <Tooltip content="Inbox" placement="bottom">
            <button ref={bell} type="button" className={`ax-g${inbox ? ' is-open' : ''}`} aria-label={unread ? `Inbox, ${unread} unread` : 'Inbox'}
              aria-expanded={inbox} onClick={() => setInbox((v) => !v)}>
              <Bell aria-hidden="true" />
              {unread ? <span className="lbi-badge">{unread > 99 ? '99+' : unread}</span> : null}
            </button>
          </Tooltip>
          {inboxAsked ? <Suspense fallback={null}><Inbox open={inbox} host={anchor} trigger={bell} onClose={() => setInbox(false)} /></Suspense> : null}
        </div>
      ) : null}
    </>
  )
}
