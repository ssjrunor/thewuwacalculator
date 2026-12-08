/*
  Author: Runor Ewhro
  description: leaderboard controls in the app header: card submit and the inbox.
*/

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Bell, Upload } from 'lucide-react'
import { APP_ROUTES } from '@/shared/lib/appRoutes'
import { isDtblVntTgt } from '@/shared/lib/isEditableEventTarget'
import { Tooltip } from '@/shared/ui/Tooltip'
import { syncPins } from '../model/pins'
import { syncSaves } from '../model/saves'
import { looksLikeCard, noteViewerChanged, notify, openSubmit, useLbChrome, watchMe } from './chrome'
import { said } from './toasts'

const Inbox = lazy(async () => ({ default: (await import('./Inbox')).Inbox }))

const SIGNED: Record<string, [string, boolean]> = {
  ok: [said.signedIn, false],
  denied: [said.signInCancelled, true],
  failed: [said.signInFailed, true],
  suspended: [said.suspended, true],
}

let handledReturn: string | null = null

// a sign-in returning from the provider: report the result, remove it from the address, and reload the viewer
function useSignInResult() {
  const location = useLocation()
  const navigate = useNavigate()
  const result = new URLSearchParams(location.search).get('signin')
  useEffect(() => {
    // one report per return, because the effect can run twice before the address drops the result
    if (!result || handledReturn === location.key) return
    handledReturn = location.key
    const params = new URLSearchParams(location.search)
    params.delete('signin')
    const said = SIGNED[result] ?? SIGNED.failed
    notify(...said)
    void noteViewerChanged()
    if (result === 'suspended') params.set('s', 'status')
    navigate({ pathname: result === 'suspended' ? `${APP_ROUTES.leaderboard}/me/account` : location.pathname, search: params.toString() }, { replace: true })
  }, [result, location.key, location.pathname, location.search, navigate])
}


export function LbHeadTools() {
  const me = useLbChrome((s) => s.me)
  const [inbox, setInbox] = useState(false)
  useSignInResult()
  const anchor = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  // mount on first open, then stay mounted so the popup can play its exit
  const [inboxAsked, setInboxAsked] = useState(false)
  if (inbox && !inboxAsked) setInboxAsked(true)

  useEffect(() => {
    // the viewer, requested first on every page, then each minute in view and when the tab is shown
    watchMe()
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'u' && event.key !== 'U') return
      if (event.metaKey || event.ctrlKey || event.altKey || isDtblVntTgt(event.target)) return
      event.preventDefault()
      openSubmit()
    }
    const paste = (event: ClipboardEvent) => {
      if (isDtblVntTgt(event.target)) return
      const text = event.clipboardData?.getData('text') ?? ''
      if (!looksLikeCard(text)) return
      event.preventDefault()
      openSubmit(text.trim())
    }
    window.addEventListener('keydown', key)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('paste', paste)
    }
  }, [])

  // pins sync to the session's account once the leaderboard is open (nothing elsewhere shows them); saves merge as
  // soon as an account is known. undefined until the service first responds
  const accountId = me ? me.account?.id ?? null : undefined
  const onBoards = useLocation().pathname.startsWith(APP_ROUTES.leaderboard)
  useEffect(() => { if (accountId !== undefined) void syncSaves(accountId) }, [accountId])
  useEffect(() => { if (accountId !== undefined && (onBoards || !accountId)) void syncPins(accountId) }, [accountId, onBoards])

  const unread = me?.account?.unread.notifications ?? 0

  return (
    <>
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
