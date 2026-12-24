/*
  Author: Runor Ewhro
  description: the uid claim form for the Account tab: a uid is claimed with a card drawn in the last 15 minutes.
*/

import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { errorText } from '@/application/server/errors'
import { TURNSTILE_KEY, Turnstile } from '@/application/ui/Turnstile'
import { lbApi } from '../../core/api/client'
import { viewerChanged } from '@/application/account/session'
import { notify, messages } from '../../core/toasts'

// claims a uid with a card drawn in the last 15 minutes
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
      notify(messages.uidClaimed)
      await viewerChanged()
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
