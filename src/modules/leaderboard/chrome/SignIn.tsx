/*
  Author: Runor Ewhro
  description: sign-in provider names, the provider return address and the uid claim form for the Account tab.
*/

import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import type { LoginProvider } from '@/domain/leaderboard/api'
import { errorText } from '../model/cardTrack'
import { TURNSTILE_KEY, Turnstile } from '../components/Turnstile'
import { lbApi } from '../api/client'
import { noteViewerChanged, notify } from './chrome'
import { said } from './toasts'

export const NAME: Record<LoginProvider, string> = { discord: 'Discord', google: 'Google' }
export const MARK: Record<LoginProvider, string> = { discord: 'D', google: 'G' }
export const day = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

// where the provider redirects the browser: this page, without an earlier sign-in result
export function here(): string {
  const url = new URL(window.location.href)
  url.searchParams.delete('signin')
  return `${url.pathname}${url.search}`
}

// claim a uid with a card drawn in the last 15 minutes
export function Claim() {
  const [input, setInput] = useState('')
  const [token, setToken] = useState<string | null>(null)
  // a turnstile token is valid for one request, so each try renders a new widget
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const send = async () => {
    if (!input.trim()) { setNote('no card link yet'); return }
    if (!token) { setNote(TURNSTILE_KEY ? 'bot check still running' : 'UID claims are unavailable right now :('); return }
    setBusy(true)
    setNote(null)
    try {
      await lbApi.login({ input: input.trim(), turnstileToken: token })
      setInput('')
      notify(said.uidClaimed)
      await noteViewerChanged()
    } catch (error) {
      setNote(errorText(error))
    } finally {
      setBusy(false)
      setToken(null)
      setRound((r) => r + 1)
    }
  }
  return (
    <form onSubmit={(event) => { event.preventDefault(); void send() }}>
      <label className="lbd-field">
        <CreditCard aria-hidden="true" />
        <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="new card link" autoComplete="off" aria-label="Card link" />
        <button type="submit" className="lbd-go" disabled={busy}>{busy ? 'Claiming' : 'Claim'}</button>
      </label>
      <Turnstile key={round} onToken={setToken} />
      {note ? <p className="lbd-note" role="alert">{note}</p> : null}
    </form>
  )
}
