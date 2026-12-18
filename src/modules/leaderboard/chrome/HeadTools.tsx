/*
  Author: Runor Ewhro
  description: leaderboard controls in the app header: card submit, the inbox, and while a curator acts as someone,
               that account's name with the time left and a stop button.
*/

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useReturnParam } from './useReturnParam'
import { Bell, Upload, VenetianMask, X } from 'lucide-react'
import type { MeResponse } from '@/domain/leaderboard/api'
import { LB } from '../core/routes'
import { isDtblVntTgt } from '@/shared/lib/isEditableEventTarget'
import { Tooltip } from '@/shared/ui/Tooltip'
import { syncPins } from '../viewer/pins'
import { syncSaves } from '../viewer/saves'
import { looksLikeCard } from './cardText'
import { viewerChanged, stopActing, useSession, watchMe } from '../viewer/session'
import { failed, notify, messages } from '../core/toasts'
import { openSubmit } from '../viewer/submit'
import { useKeys } from '../core/dom'

const Inbox = lazy(async () => ({ default: (await import('./Inbox')).Inbox }))

const SIGNED: Record<string, [string, boolean]> = {
  ok: [messages.signedIn, false],
  denied: [messages.signInCancelled, true],
  failed: [messages.signInFailed, true],
  suspended: [messages.suspended, true],
  duplicate: [messages.signInDuplicate, true],
}

// a sign-in returning from the provider: report the result and reload the viewer; a suspended account opens its
// status page
const signInResult = (result: string, params: URLSearchParams) => {
  notify(...(SIGNED[result] ?? SIGNED.failed))
  void viewerChanged()
  if (result !== 'suspended') return
  params.set('s', 'status')
  return `${LB}/me/account`
}

// discord linked roles returning from the connect callback (the service's features/discord/roles.ts ConnectResult)
const LINKED: Record<string, [string, boolean]> = {
  solon: [messages.discordSolon, false],
  son: [messages.discordSon, false],
  none: [messages.discordNone, false],
  no_account: [messages.discordNoAccount, true],
  denied: [messages.discordCancelled, true],
  failed: [messages.discordFailed, true],
}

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
    // the service ends an expired acting session itself, so read the viewer again then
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

export function LbHeadTools() {
  const me = useSession((s) => s.me)
  const [inbox, setInbox] = useState(false)
  useReturnParam('signin', signInResult)
  useReturnParam('discord', (result) => { notify(...(LINKED[result] ?? LINKED.failed)) })
  useReturnParam('act', actResult)
  const anchor = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  // mount on first open, then remain mounted so the popup can play its exit
  const [inboxAsked, setInboxAsked] = useState(false)
  if (inbox && !inboxAsked) setInboxAsked(true)

  useEffect(() => {
    // the viewer, requested first on every page, then each minute in view and when the tab is shown
    watchMe()
    const paste = (event: ClipboardEvent) => {
      if (isDtblVntTgt(event.target)) return
      const text = event.clipboardData?.getData('text') ?? ''
      if (!looksLikeCard(text)) return
      event.preventDefault()
      openSubmit(text.trim())
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [])
  // U opens the submit sheet from any page
  useKeys((event) => {
    if ((event.key !== 'u' && event.key !== 'U') || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    openSubmit()
  })

  // pins sync to the session's account when the leaderboard is open, and saves merge once the account is known;
  // undefined until the service first responds. while a curator acts as someone, that account's pins show without
  // merging this browser's
  const accountId = me ? me.account?.id ?? null : undefined
  const acting = Boolean(me?.acting)
  const onBoards = useLocation().pathname.startsWith(LB)
  useEffect(() => { if (accountId !== undefined && !acting) void syncSaves(accountId) }, [accountId, acting])
  useEffect(() => { if (accountId !== undefined && (onBoards || !accountId)) void syncPins(accountId, { acting }) }, [accountId, onBoards, acting])

  const unread = me?.account?.unread.notifications ?? 0

  return (
    <>
      {me?.acting ? <Acting me={me} acting={me.acting} /> : null}
      <Tooltip content="Submit a card (U)" placement="bottom">
        <button type="button" className="ax-g" aria-label="Submit a card" onClick={() => openSubmit()}>
          <Upload aria-hidden="true" />
        </button>
      </Tooltip>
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
