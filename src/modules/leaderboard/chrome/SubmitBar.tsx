/*
  Author: Runor Ewhro
  description: submits card links and images for leaderboard scoring.
*/

import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { ImagePlus, Image as ImageIcon, Link2, Upload, X } from 'lucide-react'
import { CARD_UPLOADS_OPEN, MAX_BUILDS_PER_SUBMIT, splitCardInputs, type SubmissionStatusResponse, type ScenarioCell } from '@/domain/leaderboard/api'
import { APP_ROUTES } from '@/shared/lib/appRoutes'
import { useNavX } from '@/shared/navigation/useNavX'
import { errorText } from '@/application/server/errors'
import { trackText, useSubmissionTrack } from './track'
import { buildPath } from '../core/routes'
import { resFace, resName, scoreInk } from '../core/game'
import { pct1 } from '../core/text'
import { TURNSTILE_KEY, Turnstile } from '@/application/ui/Turnstile'
import { lbApi } from '../core/api/client'
import { ServerError } from '@/application/server/client'
import { addSent, closeSubmit, dropSent, noteSettled, openSubmit, type SentSubmission, useSubmit } from '../viewer/submit'
import { refreshMe, useSession } from '@/application/account/session'
import { skipsSubmitCheck } from '../viewer/session'
import { FaqDialog } from './FaqDialog'
import { CardSource } from './CardSource'
import { isCardSourceKnown, markCardSourceKnown } from '@/application/persistence/lbCardSource'
import { queryClient } from '@/shared/lib/queryClient'
import { can } from '@/domain/app/permissions'
import { useReopen, useService } from '@/application/server/status'
import { ServiceDock, ServicePlatter } from './ServiceDock'
import { useShapeMorph } from './noticeParts'
import { platterOf } from './serviceText'
import { lbq } from '../core/api/queries'

const LB = APP_ROUTES.leaderboard
// how long a finished submission shows in the stack
const LINGER_MS = 15_000
const DONE = new Set<SubmissionStatusResponse['status']>(['scored', 'rejected', 'insufficient_data'])
const SHOWN = 3

// submission restriction or null when open, with an exemption for service administrators
function usePaused(): string | null {
  const { mode, notice } = useService()
  const exempt = useSession((s) => can(s.me?.account?.roles ?? [], 'service.manage'))
  return mode === 'open' || exempt ? null : notice?.message ?? 'maintenance is ongoing...'
}

function OpenBar({ seen, onSeen }: { seen: string | null; onSeen: (id: string) => void }) {
  const paused = usePaused() != null
  const service = useService()
  const shape = useRef<HTMLDivElement & HTMLButtonElement>(null)
  const docked = paused || service.phase === 'trouble'
  const platter = docked ? null : platterOf(service, service.ended, service.now)
  const shown = platter && platter.id !== seen ? platter : null
  useShapeMorph(shape, docked ? 'dock' : shown ? 'platter' : 'bar')
  if (docked) return <ServiceDock view={service} now={service.now} shapeRef={shape} />
  const bar = (
    <button ref={shown ? undefined : shape} type="button" className="lbd-bar" onClick={() => openSubmit()}>
      <Upload aria-hidden="true" /><span className="lbd-bt">Submit a card link or image</span><kbd>U</kbd>
    </button>
  )
  return shown ? <ServicePlatter text={shown} onDismiss={() => onSeen(shown.id)} shapeRef={shape}>{bar}</ServicePlatter> : bar
}

function Sheet({ prefill }: { prefill: string | null }) {
  const [input, setInput] = useState(prefill ?? '')
  const [image, setImage] = useState<File | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const unchecked = useSession((s) => skipsSubmitCheck(s.me))
  // typed input stays in the field through a pause
  const paused = usePaused()
  const field = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  // skip the guide for a sheet opened by a pasted card
  const [source, setSource] = useState(() => !prefill && !isCardSourceKnown())
  // stay mounted after the first showing, so hiding it can animate
  const [shown, setShown] = useState(source)
  const [over, setOver] = useState(false)
  useEffect(() => { field.current?.focus() }, [])

  const links = splitCardInputs(input)
  const many = links.length > 1

  const take = (files: FileList | null) => {
    const file = [...files ?? []].find((f) => f.type.startsWith('image/'))
    if (!file) { setNote("that's not an image"); return }
    setImage(file)
    setNote(files!.length > 1 ? 'one at a time, took the first image' : null)
  }
  const drop = (event: DragEvent) => {
    setOver(false)
    if (!CARD_UPLOADS_OPEN || !event.dataTransfer.files.length) return
    event.preventDefault()
    take(event.dataTransfer.files)
  }

  // replace line breaks in a pasted list, which a one-line field drops
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (CARD_UPLOADS_OPEN && event.clipboardData.files.length) { event.preventDefault(); take(event.clipboardData.files); return }
    const text = event.clipboardData.getData('text')
    if (!/[\r\n]/.test(text)) return
    event.preventDefault()
    const el = event.currentTarget
    const at = el.selectionStart ?? input.length
    const to = el.selectionEnd ?? at
    setInput(`${input.slice(0, at)}${splitCardInputs(text).join(', ')}${input.slice(to)}`)
  }

  const send = async () => {
    if (paused != null) return
    if (!image && !links.length) { setNote('no card link yet'); field.current?.focus(); return }
    if (!image && links.length > MAX_BUILDS_PER_SUBMIT) { setNote(`easy, ${MAX_BUILDS_PER_SUBMIT} builds at a time`); return }
    if (!token && !unchecked) { setNote(TURNSTILE_KEY ? 'bot check still running' : 'submitting is unfortunately unavailable :('); return }
    const turnstileToken = token ?? undefined
    setBusy(true)
    setNote(null)
    // a token is valid for one request, so a refusal or leftover links request a new one
    const again = () => { setToken(null); setRound((r) => r + 1) }
    try {
      if (image || !many) {
        const { duplicate, ...status } = await (image ? lbApi.submitImage(image, token) : lbApi.submit({ input: links[0], turnstileToken }))
        addSent({ status, duplicate, sentAt: Date.now() })
        markCardSourceKnown()
        closeSubmit()
        return
      }
      const { results } = await lbApi.submitMany({ inputs: links, turnstileToken })
      const at = Date.now()
      addSent(...results.flatMap((r) => {
        if (!r.ok) return []
        const { duplicate, ...status } = r.card
        return [{ status, duplicate, sentAt: at }]
      }))
      if (results.some((r) => r.ok)) markCardSourceKnown()
      const left = results.filter((r) => !r.ok)
      if (!left.length) { closeSubmit(); return }
      // unsent input stays in the field with its refusal reasons
      const why = [...new Set(left.map((r) => r.ok ? '' : errorText(new ServerError(0, r.error.code, r.error.message))))]
      setInput(left.map((r) => r.input).join(', '))
      setNote(`${results.length - left.length} sent! ${left.length} couldn't go through. ${why.join(' ')}`)
      again()
    } catch (error) {
      setNote(errorText(error))
      // refresh the session when the service requires a bot check
      if (error instanceof ServerError && error.code === 'turnstile_failed' && unchecked) void refreshMe()
      again()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="lbd-sheet" onSubmit={(event) => { event.preventDefault(); void send() }}
      onDragOver={(event) => { if (CARD_UPLOADS_OPEN && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true) } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false) }} onDrop={drop}>
      <div className={`crl-fold${source ? ' on' : ''}`} inert={!source}>
        <div>{shown ? <CardSource field={box} /> : null}</div>
      </div>
      <div ref={box} className={`lbd-field${over ? ' over' : ''}`}>
        {image ? <>
          <ImageIcon aria-hidden="true" />
          <span className="lbd-file">{image.name}</span>
          <button type="button" className="lbd-img" aria-label="Remove image" title="Remove image" disabled={busy} onClick={() => setImage(null)}><X aria-hidden="true" /></button>
        </> : <>
          <Link2 aria-hidden="true" />
          <input ref={field} value={input} onChange={(event) => setInput(event.target.value)} onPaste={paste}
            placeholder="card links or file names" autoComplete="off" aria-label="Card links" />
          {many ? <span className={`lbd-n${links.length > MAX_BUILDS_PER_SUBMIT ? ' over' : ''}`}>{links.length} / {MAX_BUILDS_PER_SUBMIT}</span> : null}
          {CARD_UPLOADS_OPEN ? <button type="button" className="lbd-img" aria-label="Upload a card image" title="Upload a card image" onClick={() => picker.current?.click()}><ImagePlus aria-hidden="true" /></button> : null}
        </>}
        {CARD_UPLOADS_OPEN ? <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" hidden
          onChange={(event) => { if (event.target.files?.length) take(event.target.files); event.target.value = '' }} /> : null}
        <button type="submit" className="lbd-go" disabled={busy || paused != null}>{busy ? 'Sending' : paused != null ? 'Paused' : many && !image ? `Submit ${links.length}` : 'Submit'}</button>
      </div>
      {unchecked ? null : <Turnstile key={round} onToken={setToken} />}
      {paused ?? note ? <p className="lbd-note" role="alert">{paused ?? note}</p> : null}
      <div className="lbd-foot">
        <span>{image ? "no one else will see this other than you... until it's verified" : `up to ${MAX_BUILDS_PER_SUBMIT} links`}</span>
        <button type="button" className="crl-q" aria-expanded={source}
          onClick={() => { if (source) markCardSourceKnown(); setSource(!source); setShown(true) }}>{source ? 'hide this' : 'where do i get one?'}</button>
        <kbd>Esc</kbd>
      </div>
    </form>
  )
}

function Sent({ sent, hidden }: { sent: SentSubmission; hidden: boolean }) {
  const navigate = useNavX()
  const [best, setBest] = useState<ScenarioCell | null>(null)
  const [own, setOwn] = useState(false)
  const track = useSubmissionTrack(sent.status, (status) => {
    noteSettled(status.buildId)
    if (status.status !== 'scored' || !status.buildId) return
    queryClient.fetchQuery(lbq.build(status.buildId)).then((d) => setBest(d.best), () => undefined)
    if (status.verified === false) {
      queryClient.fetchQuery({ ...lbq.myProfile(), staleTime: 0 })
        .then((profile) => setOwn(profile.builds.some((build) => build.buildId === status.buildId)), () => undefined)
    }
  })
  const status = track.status ?? sent.status
  const done = DONE.has(status.status) || track.stalled
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => dropSent(sent.status.cardId), LINGER_MS)
    return () => window.clearTimeout(timer)
  }, [done, sent.status.cardId])

  const line = track.unreachable && !track.stalled
    ? { text: 'um, the service is unreachable, investigating...', tone: 'wait' as const }
    : trackText(status, track.stalled)
  const res = status.resonatorId ?? null
  // an unverified build opens from its owner's profile because it has no public page
  const to = status.verified === false ? own ? `${LB}/me?build=${status.buildId}` : null
    : status.buildId ? buildPath(status.buildId) : null

  return (
    <div className={`lbd-card ${line.tone}`} hidden={hidden}>
      <button type="button" className="lbd-open" disabled={!to} onClick={() => { if (to) navigate(to) }}>
        <span className={`lbd-face${res ? '' : ' wait'}`}>{res ? <img src={resFace(res)} alt="" /> : null}</span>
        <span className="lbd-tx">
          <b>{res ? resName(res) : 'New build'}</b>
          <small>{sent.duplicate ? 'already submitted. ' : ''}{line.text}</small>
        </span>
        {best?.score != null ? (
          <span className="lbd-sc"><em style={scoreInk(best.score)}>{pct1(best.score)}</em>{best.rank != null ? <small>#{best.rank} of {best.total}</small> : null}</span>
        ) : null}
      </button>
      <button type="button" className="lbd-x" aria-label="Dismiss" onClick={() => dropSent(sent.status.cardId)}><X aria-hidden="true" /></button>
    </div>
  )
}

export function SubmitBar() {
  const { pathname } = useLocation()
  const open = useSubmit((s) => s.open)
  const prefill = useSubmit((s) => s.prefill)
  const sent = useSubmit((s) => s.sent)
  const asking = useSubmit((s) => s.faqOpen)
  const comp = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState(false)
  const [seen, setSeen] = useState<string | null>(null)
  useReopen(useService().mode)
  const onBoards = pathname.startsWith(LB)

  useEffect(() => {
    if (!open) return
    const down = (event: MouseEvent) => { if (!comp.current?.contains(event.target as Node)) closeSubmit() }
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') closeSubmit() }
    document.addEventListener('mousedown', down)
    window.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key) }
  }, [open])

  return (
    <div className="lbd">
      {/* every submission stays mounted, so hidden ones are tracked until they are scored or refused */}
      {sent.length ? (
        <div className="lbd-stack" aria-live="polite">
          {sent.map((one, i) => <Sent key={one.status.cardId} sent={one} hidden={!all && i >= SHOWN} />)}
          {sent.length > SHOWN ? <button type="button" className="lbd-more" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `${sent.length - SHOWN} more`}</button> : null}
        </div>
      ) : null}
      {open || onBoards ? (
        <div ref={comp} className={`lbd-comp${open ? ' open' : ''}${asking ? ' asking' : ''}`}>
          {open ? <Sheet key={prefill ?? ''} prefill={prefill} />
            : <OpenBar seen={seen} onSeen={setSeen} />}
        </div>
      ) : null}
      {onBoards ? <FaqDialog /> : null}
    </div>
  )
}
