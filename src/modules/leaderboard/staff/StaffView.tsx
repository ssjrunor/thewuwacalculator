/*
  Author: Runor Ewhro
  description: displays moderation queues for builds, reports, failed card reads, appeals and profile content.
*/

import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { BuildDetailResponse, ReportDetailResponse, StaffRead, StaffReadReason, StaffReport, StaffUnverifiedBuild } from '@/domain/leaderboard/api'
import type { MediaItem, SanctionKind, StaffAppeal, StaffDocument } from '@/domain/app/api'
import { can, ROLE_DEFS, topRole } from '@/domain/app/permissions'
import { actAsPlayer } from '../viewer/session'
import { lbApi } from '../core/api/client'
import { invalidate, invalidateLb, lbKeys, lbq } from '../core/api/queries'
import { errorText } from '@/application/server/errors'
import { agoText, dayText, pct1, fmtUid, playerName } from '../core/text'
import { resFace, resName } from '../core/game'
import { useScope } from '../core/scope'
import { wouldBe } from '../core/rows'
import { ReadCheck } from '../build/ReadCheck'
import { messages, notify, failed } from '../core/toasts'
import { appApi } from '@/application/server/api'

type Queue = 'reports' | 'reads' | 'builds' | 'appeals' | 'profiles' | 'media'
const QUEUES: Array<[Queue, string]> = [['reports', 'Reports'], ['reads', 'Reads'], ['builds', 'Unverified'], ['appeals', 'Appeals'], ['profiles', 'Profiles'], ['media', 'Images']]
const READ_REASON: Record<StaffReadReason, string> = { read_failed: 'Read failed', unreadable: 'Unreadable', uid_unreadable: 'UID unreadable',
  incomplete_build: 'Incomplete build', stuck: 'Waiting for its read' }
const REASON: Record<StaffReport['reason'], string> = { misread: 'Misread', not_owner: 'Not their build', abuse: 'Abusive', other: 'Other' }
const SANCTION: Record<SanctionKind, string> = { warn: 'Warn', mute: 'Mute', suspend: 'Suspend', ban: 'Ban' }

interface Lists { reports: StaffReport[]; reads: StaffRead[]; builds: StaffUnverifiedBuild[]; appeals: StaffAppeal[]; profiles: StaffDocument[]; media: MediaItem[] }

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="stf-f"><span>{label}</span><div>{children}</div></div>
}

// the subject of a sanction: an account, or a build's uid
type Subject = { kind: 'uid' | 'account'; id: string }

// warn, mute, suspend or ban the player behind a report
function Sanction({ subject, reportId, onDone }: { subject: Subject; reportId: string; onDone: (message: string) => void }) {
  const [kind, setKind] = useState<SanctionKind>('warn')
  const [days, setDays] = useState<number | null>(3)
  const [reason, setReason] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const timed = kind === 'suspend' || kind === 'mute'
  const issue = () => {
    if (!reason.trim()) { setNote('add a reason, the player sees it'); return }
    if (kind === 'suspend' && days == null) { setNote('pick how long'); return }
    setNote(null)
    appApi.staff.sanction({ subjectKind: subject.kind, subjectId: subject.id, kind, reason: reason.trim(), reportId, ...(timed && days != null ? { days } : {}) })
      .then(() => onDone(messages.sanctioned(SANCTION[kind])), (e: unknown) => setNote(errorText(e)))
  }
  return (
    <div className="stf-san">
      <div className="stf-seg" role="radiogroup" aria-label="Sanction">
        {(Object.keys(SANCTION) as SanctionKind[]).map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{SANCTION[k]}</button>)}
      </div>
      {timed ? <div className="stf-days">{[1, 3, 7, 30].map((n) => <button key={n} type="button" className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} {n === 1 ? 'day' : 'days'}</button>)}
        {kind === 'mute' ? <button type="button" className={days == null ? 'on' : ''} onClick={() => setDays(null)}>Until lifted</button> : null}</div> : null}
      <textarea value={reason} rows={2} maxLength={500} placeholder="reason, shown to the player" aria-label="Reason" onChange={(event) => setReason(event.target.value)} />
      <div className="stf-acts">{note ? <span className="bad">{note}</span> : null}<button type="button" className="act go" onClick={issue}>Issue {SANCTION[kind].toLowerCase()}</button></div>
    </div>
  )
}

function ReportPane({ r, onDone }: { r: StaffReport; onDone: (message: string) => void }) {
  const detailRead = useQuery(lbq.staffReport(r.id))
  const detail: ReportDetailResponse | null = detailRead.data ?? null
  // a submission report has no build until staff enter the uid the reader missed
  const buildRead = useQuery({ ...lbq.build(r.buildId ?? ''), enabled: r.buildId != null })
  // undefined while loading; null when it could not be read
  const build: BuildDetailResponse | null | undefined = buildRead.isError ? null : buildRead.data
  const [resolution, setResolution] = useState('')
  const [hide, setHide] = useState(false)
  const [noteText, setNoteText] = useState('')
  const readError = detailRead.error
  useEffect(() => { if (readError) failed(readError) }, [readError])

  const close = (status: 'resolved' | 'dismissed') => lbApi.staff.resolve(r.id, {
    status, ...(resolution.trim() ? { resolution: resolution.trim() } : {}),
    ...(status === 'resolved' && hide ? { hideBuild: true } : {}),
  }).then(() => {
    // hiding a build changes every board and profile that listed it
    if (status === 'resolved' && hide) void invalidateLb()
    onDone(status === 'resolved' ? messages.reportResolved : messages.reportDismissed)
  }, failed)
  const take = () => lbApi.staff.take(r.id, !r.assignedTo).then(() => onDone(messages.reportTaken(!r.assignedTo)), failed)
  const note = () => lbApi.staff.note(r.id, noteText.trim()).then(() => { setNoteText(''); void invalidate(lbKeys.staffReport(r.id)) },
    failed)
  // a build's sanctions apply to its uid
  const subject: Subject | null = build?.uid ? { kind: 'uid', id: build.uid } : null
  // the name check's reading becomes the build's name, which renames the player on every board, and closes the report
  const applyName = (name: string) => r.buildId && lbApi.staff.fillIn(r.buildId, { name })
    .then(() => lbApi.staff.resolve(r.id, { status: 'resolved', resolution: `Checked against the card: the name is "${name}".` }))
    .then(() => { void invalidateLb(); onDone(messages.nameUsed) }, failed)

  return (
    <div className="stf-d">
      <header><h4>{r.buildId ? 'Build report' : 'Submission report'}</h4><span className="stf-tag">{REASON[r.reason]}</span>
        <button type="button" className="lk" onClick={() => void take()}>{r.assignedTo ? `Taken by ${r.assignedTo}. Release` : 'Assign to me'}</button></header>
      <div className="stf-ctx">
        {!r.buildId ? <span className="quiet">submission {r.cardId} was refused, no build until a UID is entered</span>
          : build ? <><img src={resFace(build.snapshot.resonator.id)} alt="" /><span><b>{playerName({ name: build.name })}</b>
          <small>{resName(build.snapshot.resonator.id)}{build.uid ? `, UID ${fmtUid(build.uid)}` : ''}</small></span></>
          : build === null ? <span className="quiet">this build isn't available</span> : <span className="quiet">loading...</span>}
      </div>
      {/* identify parser reports by the "Automatic:" prefix in ingest.ts */}
      {r.details ? <Field label={r.details.startsWith('Automatic:') ? 'Reader says' : 'Reporter says'}><q>{r.details}</q></Field> : null}
      {r.suggestion ? <Field label="Name check"><p>reads <b>{r.suggestion.name}</b>{r.suggestion.agrees ? ', the same as the reader' : ''}</p>
        {r.buildId ? <div className="stf-acts"><button type="button" className="act go" onClick={() => void applyName(r.suggestion!.name)}>
          {r.suggestion.agrees ? 'Confirm this name' : 'Use this name'}</button></div> : null}</Field> : null}
      <Field label="Reported">{agoText(r.createdAt)}</Field>
      <Field label="Card"><ReadCheck buildId={r.buildId} submissionId={r.cardId} fixes={r.reason === 'misread'} /></Field>
      {detail?.notes.length ? <Field label="Notes">{detail.notes.map((n) => <p key={n.id} className="stf-note"><b>{n.author}</b> {n.body}</p>)}</Field> : null}
      <div className="stf-addnote">
        <input value={noteText} maxLength={2000} placeholder="add a note for staff" aria-label="Note" onChange={(event) => setNoteText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && noteText.trim()) void note() }} />
      </div>
      <div className="stf-close">
        <input value={resolution} maxLength={500} placeholder="resolution (optional)" aria-label="Resolution" onChange={(event) => setResolution(event.target.value)} />
        {r.buildId ? <label className="stf-chk"><input type="checkbox" checked={hide} onChange={(event) => setHide(event.target.checked)} />Hide the build</label> : null}
        <div className="stf-acts"><button type="button" className="act" onClick={() => void close('dismissed')}>Dismiss</button>
          <button type="button" className="act go" onClick={() => void close('resolved')}>Resolve</button></div>
      </div>
      {subject ? <Field label={`Sanction UID ${fmtUid(subject.id)}`}>
        <Sanction subject={subject} reportId={r.id} onDone={onDone} /></Field> : null}
    </div>
  )
}

// a card whose read placed no build: why, whose, the card itself with the uid fix, and reading it again or dismissing it
function ReadPane({ x, onDone }: { x: StaffRead; onDone: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const run = (act: () => Promise<unknown>, message: string) => {
    setBusy(true)
    act().then(() => onDone(message), failed).finally(() => setBusy(false))
  }
  return (
    <div className="stf-d">
      <header><h4>{READ_REASON[x.reason]}</h4><span className="stf-tag">{x.source === 'upload' ? 'Upload' : 'Kuro card'}</span></header>
      {x.error ? <Field label="Error"><code>{x.error}</code></Field> : null}
      {x.attempts != null ? <Field label="Attempts">{x.attempts}</Field> : null}
      <Field label="Sent by">{x.owners.length
        ? x.owners.map((o) => <p key={o.uid}>{o.name ?? 'no name yet'}<small>UID {fmtUid(o.uid)}</small></p>)
        : <span className="quiet">not recorded, signed out or sent before this was kept</span>}</Field>
      {x.uid ? <Field label="UID read">{fmtUid(x.uid)}</Field> : null}
      <Field label={x.reason === 'stuck' ? 'Fetched' : 'Refused'}>{agoText(x.at)}</Field>
      <Field label="Card"><ReadCheck key={x.cardId} buildId={null} submissionId={x.cardId} fixes start /></Field>
      <div className="stf-acts">
        {x.reason !== 'stuck' ? <button type="button" className="act" disabled={busy}
          onClick={() => run(() => lbApi.staff.dismissRead(x.cardId), messages.readDismissed)}>Dismiss</button> : null}
        <button type="button" className="act go" disabled={busy || !x.imageKept}
          onClick={() => run(() => lbApi.staff.reread(x.cardId), messages.readQueued)}>Read again</button>
      </div>
    </div>
  )
}

// a build read from an uploaded image, shown beside that image
function UnverifiedPane({ b, onDone }: { b: StaffUnverifiedBuild; onDone: () => void }) {
  return (
    <div className="stf-d">
      <header><h4>{resName(b.resonatorId)}</h4><span className="stf-tag">UID {fmtUid(b.uid)}</span></header>
      <Field label="Player">{b.name ?? 'no verified build yet'}</Field>
      <Field label="Score">{b.score != null ? pct1(b.score) : 'Scoring'}</Field>
      {wouldBe(b) ? <Field label="Rank if verified">{wouldBe(b)}</Field> : null}
      <Field label="Uploaded">{agoText(b.at)}</Field>
      <Field label="Card"><ReadCheck buildId={b.buildId} fixes start onDone={onDone} /></Field>
    </div>
  )
}

function AppealPane({ a, onDone }: { a: StaffAppeal; onDone: (message: string) => void }) {
  const [status, setStatus] = useState<'upheld' | 'granted'>('upheld')
  const [response, setResponse] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const send = () => {
    if (!response.trim()) { setNote('add a reply for the player'); return }
    appApi.staff.decide(a.id, { status, response: response.trim() }).then(() => onDone(messages.appealDecided(status === 'granted')),
      (e: unknown) => setNote(errorText(e)))
  }
  return (
    <div className="stf-d">
      <header><h4>{SANCTION[a.sanction.kind]} appeal</h4><span className="stf-tag">{a.sanction.subjectKind === 'uid' ? `UID ${fmtUid(a.sanction.subjectId)}` : 'Account'}</span></header>
      <Field label="Sanction"><q>{a.sanction.reason}</q><small>by {a.sanction.issuedBy}, {dayText(a.sanction.createdAt)}{a.sanction.expiresAt ? `, until ${dayText(a.sanction.expiresAt)}` : ''}</small></Field>
      <Field label="Appeal"><q>{a.body}</q></Field>
      <div className="stf-seg" role="radiogroup" aria-label="Decision">
        <button type="button" role="radio" aria-checked={status === 'upheld'} className={status === 'upheld' ? 'on' : ''} onClick={() => setStatus('upheld')}>Deny appeal</button>
        <button type="button" role="radio" aria-checked={status === 'granted'} className={status === 'granted' ? 'on' : ''} onClick={() => setStatus('granted')}>Grant appeal and lift sanction</button>
      </div>
      <textarea value={response} rows={3} maxLength={2000} placeholder="reply to the player" aria-label="Reply" onChange={(event) => setResponse(event.target.value)} />
      <div className="stf-acts">{note ? <span className="bad">{note}</span> : null}<button type="button" className="act go" onClick={send}>Send decision</button></div>
    </div>
  )
}

function DocPane({ doc, onDone }: { doc: StaffDocument; onDone: (message: string) => void }) {
  const body = doc.body as Record<string, unknown> | null
  const text = (key: string) => typeof body?.[key] === 'string' ? body[key] as string : null
  const links = Array.isArray(body?.links) ? body.links as Array<{ label: string; url: string }> : []
  return (
    <div className="stf-d">
      <header><h4>{doc.kind === 'profile' ? 'Profile' : doc.kind === 'card' ? 'Card look' : doc.kind}</h4><span className="stf-tag">{doc.kind === 'profile' ? `UID ${fmtUid(doc.ownerId)}` : doc.ownerId.slice(0, 8)}</span></header>
      {text('displayName') ? <Field label="Display name">{text('displayName')}</Field> : null}
      {text('bio') ? <Field label="Signature"><q>{text('bio')}</q></Field> : null}
      {links.length ? <Field label="Links">{links.map((l) => <p key={l.url}>{l.label}: <code>{l.url}</code></p>)}</Field> : null}
      <Field label="Written">{agoText(doc.updatedAt)}</Field>
      <div className="stf-acts">
        <button type="button" className="act" onClick={() => { void appApi.staff.clear(doc.kind, doc.ownerId).then(() => onDone(messages.contentCleared), failed) }}>Clear content</button>
        <button type="button" className="act go" onClick={() => { void appApi.staff.reviewed(doc.kind, doc.ownerId, doc.updatedAt).then(() => onDone(messages.reviewed), failed) }}>Mark reviewed</button>
      </div>
    </div>
  )
}

function MediaPane({ m, onDone }: { m: MediaItem; onDone: (message: string) => void }) {
  const review = (status: 'approved' | 'rejected') => appApi.staff.reviewMedia(m.id, status)
    .then(() => onDone(messages.image(status === 'approved')), failed)
  return (
    <div className="stf-d">
      <header><h4>{m.purpose === 'avatar' ? 'Avatar' : m.purpose === 'banner' ? 'Banner' : 'Card image'}</h4><span className="stf-tag">{Math.round(m.byteSize / 1024)} KB</span></header>
      <div className={`stf-img ${m.purpose}`}><img src={appApi.mediaUrl(m.id)} alt="" /></div>
      <Field label="Uploaded">{agoText(m.createdAt)}</Field>
      <div className="stf-acts">
        <button type="button" className="act" onClick={() => void review('rejected')}>Reject</button>
        <button type="button" className="act go" onClick={() => void review('approved')}>Approve</button>
      </div>
    </div>
  )
}

// a uid, or a profile address (a link to /leaderboard/p/<slug>, or the slug itself)
function actTarget(text: string): { uid: string } | { slug: string } | null {
  const value = text.trim()
  if (/^\d{9}$/.test(value.replace(/\s/g, ''))) return { uid: value.replace(/\s/g, '') }
  const slug = value.match(/\/p\/([^/?#\s]+)/)?.[1] ?? (/^[\p{L}\p{N}-]+$/u.test(value) ? value : null)
  return slug ? { slug: decodeURIComponent(slug).toLowerCase() } : null
}

// a curator can act as anyone by uid or profile address
function ActAs() {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const go = () => {
    const target = actTarget(text)
    if (!target) { setNote('a UID or a profile link'); return }
    setBusy(true)
    setNote(null)
    actAsPlayer(target).catch((e: unknown) => { setNote(errorText(e)); setBusy(false) })
  }
  return (
    <form className="stf-actas" onSubmit={(event) => { event.preventDefault(); go() }}>
      <input value={text} onChange={(event) => setText(event.target.value)} placeholder="UID or profile link" aria-label="UID or profile link" autoComplete="off" />
      <button type="submit" className="act go" disabled={busy}>{busy ? 'Opening' : 'Act as'}</button>
      {note ? <span className="bad" role="alert">{note}</span> : null}
    </form>
  )
}

// the cards waiting on staff in the reads queue, every reason together
export const readTotal = (counts: Partial<Record<StaffReadReason, number>>) => Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0)

export function StaffView() {
  const { me } = useScope()
  const roles = me?.account?.roles ?? []
  const top = topRole(roles)
  const [queue, setQueue] = useState<Queue>('reports')
  const [pick, setPick] = useState<string | null>(null)

  const allowed = can(roles, 'lb.reports.review')
  // load each queue with a separate query key
  const reports = useQuery({ ...lbq.staffReports(), enabled: allowed }).data?.reports
  const unverified = useQuery({ ...lbq.staffUnverified(), enabled: allowed }).data
  const reads = useQuery({ ...lbq.staffReads(), enabled: allowed }).data
  const appeals = useQuery({ ...lbq.staffAppeals(), enabled: allowed }).data?.appeals
  const profiles = useQuery({ ...lbq.staffDocuments(), enabled: allowed }).data?.documents
  const media = useQuery({ ...lbq.staffMedia(), enabled: allowed }).data?.media
  const lists: Partial<Lists> = { reports, reads: reads?.reads, builds: unverified?.builds, appeals, profiles, media }

  if (!allowed) return <main className="lpage"><div className="empty">staff only, sorry</div></main>

  const done = (message: string) => { notify(message); setPick(null); void invalidate(lbKeys.staff()) }
  const keyOf = (x: { id?: string; kind?: string; ownerId?: string }) => x.id ?? `${x.kind}:${x.ownerId}`
  const list: Array<{ key: string; face: string | null; title: string; sub: string; at: number }> =
    queue === 'reports' ? (lists.reports ?? []).map((r) => ({ key: r.id, face: null, title: r.buildId ? 'Build report' : 'Submission report', sub: `${REASON[r.reason]}${r.details ? `: ${r.details}` : ''}`, at: r.createdAt }))
    : queue === 'reads' ? (lists.reads ?? []).map((x) => ({ key: x.cardId, face: null, title: READ_REASON[x.reason],
      sub: x.error ?? (x.owners[0] ? `${x.owners[0].name ?? 'no name yet'}, UID ${fmtUid(x.owners[0].uid)}` : x.uid ? `UID ${fmtUid(x.uid)}` : `submission ${x.cardId}`), at: x.at }))
    : queue === 'builds' ? (lists.builds ?? []).map((b) => ({ key: b.buildId, face: resFace(b.formId), title: resName(b.resonatorId), sub: `UID ${fmtUid(b.uid)}, ${b.score != null ? pct1(b.score) : 'scoring'}`, at: b.at }))
    : queue === 'appeals' ? (lists.appeals ?? []).map((a) => ({ key: a.id, face: null, title: `${SANCTION[a.sanction.kind]} appeal`, sub: a.body, at: a.createdAt }))
    : queue === 'profiles' ? (lists.profiles ?? []).map((d) => ({ key: keyOf(d), face: null, title: d.kind === 'profile' ? `Profile, UID ${fmtUid(d.ownerId)}` : 'Card look', sub: 'waiting for review', at: d.updatedAt }))
    : (lists.media ?? []).map((m) => ({ key: m.id, face: appApi.mediaUrl(m.id), title: m.purpose === 'avatar' ? 'Avatar' : m.purpose === 'banner' ? 'Banner' : 'Card image', sub: 'waiting for review', at: m.createdAt }))
  const picked = pick ?? list[0]?.key ?? null
  const count = (q: Queue) => q === 'builds' ? unverified?.total : q === 'reads' ? (reads ? readTotal(reads.counts) : undefined)
    : (q === 'reports' ? lists.reports : q === 'appeals' ? lists.appeals : q === 'profiles' ? lists.profiles : lists.media)?.length
  // after a reader or storage fix, every failed read shown is sent again in one batch
  const failedReads = (lists.reads ?? []).filter((x) => x.reason === 'read_failed' && x.imageKept).map((x) => x.cardId).slice(0, 100)
  const rereadFailed = () => lbApi.staff.rereadMany(failedReads)
    .then((result) => done(messages.readsQueued(result.queued, result.skipped.length)), failed)

  return (
    <main className="lpage stf">
      <div className="stf-top"><h1 className="k-ttl">Staff</h1>{top ? <span className="k-read">{ROLE_DEFS[top].name}</span> : null}
        {can(roles, 'accounts.act') ? <ActAs /> : null}</div>
      <div className="stf-grid">
        <nav className="stf-n" aria-label="Queues">
          {QUEUES.map(([k, label]) => <button key={k} type="button" className={queue === k ? 'on' : ''} onClick={() => { setQueue(k); setPick(null) }}>
            {label}<small>{count(k) ?? ''}</small></button>)}
        </nav>
        <div className="stf-l">
          {queue === 'reads' && failedReads.length > 1 ? <div className="stf-bulk">
            <span>{failedReads.length} failed reads</span>
            <button type="button" className="act" onClick={() => void rereadFailed()}>Read them all again</button></div> : null}
          {!list.length ? <p className="stf-empty">{count(queue) == null ? 'loading...' : 'nothing waiting, nice'}</p>
            : list.map((x) => (
              <button key={x.key} type="button" className={`stf-q${x.key === picked ? ' on' : ''}`} onClick={() => setPick(x.key)}>
                {x.face ? <img src={x.face} alt="" /> : <span className="stf-dot" />}
                <span><b>{x.title}</b><small>{x.sub}</small></span><time>{agoText(x.at)}</time>
              </button>
            ))}
        </div>
        {(() => {
          if (!picked) return <div className="stf-d quiet">nothing picked yet</div>
          if (queue === 'reports') { const r = lists.reports?.find((x) => x.id === picked); return r ? <ReportPane key={r.id} r={r} onDone={done} /> : null }
          if (queue === 'reads') { const x = lists.reads?.find((y) => y.cardId === picked); return x ? <ReadPane key={x.cardId} x={x} onDone={done} /> : null }
          if (queue === 'builds') { const b = lists.builds?.find((x) => x.buildId === picked); return b ? <UnverifiedPane key={b.buildId} b={b} onDone={() => setPick(null)} /> : null }
          if (queue === 'appeals') { const a = lists.appeals?.find((x) => x.id === picked); return a ? <AppealPane key={a.id} a={a} onDone={done} /> : null }
          if (queue === 'profiles') { const d = lists.profiles?.find((x) => keyOf(x) === picked); return d ? <DocPane key={picked} doc={d} onDone={done} /> : null }
          const m = lists.media?.find((x) => x.id === picked)
          return m ? <MediaPane key={m.id} m={m} onDone={done} /> : null
        })()}
      </div>
    </main>
  )
}
