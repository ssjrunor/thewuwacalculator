/*
  Author: Runor Ewhro
  description: staff check of a build against its card image, with the fixes for a misread report and the
               verification of an uploaded image.
*/

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { StaffBuildDetails, StaffSubmissionResponse } from '@/domain/leaderboard/api'
import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import { Select } from '@/application/ui/Select'
import { getResById } from '@/data/catalog/resonatorCatalogService'
import { listWpnsByTy } from '@/data/catalog/weaponCatalogService'
import AppLdrVrly from '@/shared/ui/AppLoaderOverlay'
import { lbApi } from '../core/api/client'
import { invalidate, invalidateLb, lbKeys } from '../core/api/queries'
import { errorText } from '@/application/server/errors'
import { CardBuildError, loadPendingCard, type CardBuild } from './cardBuild'
import { dayText } from '../core/text'
import { LbCard } from './LbCard'
import { messages, notify, failed } from '../core/toasts'

const CARD_WIDTH = 992

// a submission queued for another read by staff, which its view polls every few seconds until a new read is listed, for at
// most READ_WAIT_MS. by submission id: its count of reads when sent, and the end of the wait
const READ_POLL_MS = 3_000
const READ_WAIT_MS = 3 * 60_000
const rereads = new Map<string, { reads: number; until: number }>()
const awaitRead = (submission: StaffSubmissionResponse) => rereads.set(submission.cardId, { reads: submission.reads.length, until: Date.now() + READ_WAIT_MS })
function readAwaited(submission: StaffSubmissionResponse | undefined): boolean {
  const wait = submission && rereads.get(submission.cardId)
  if (!wait) return false
  if (submission.reads.length > wait.reads || Date.now() > wait.until) { rereads.delete(submission.cardId); return false }
  return true
}

// the width of an element, followed as it resizes
function useWidth() {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

// the app's card for the data read, drawn once per read
function AsRead({ submission }: { submission: StaffSubmissionResponse }) {
  // a submission refused for its uid alone is shown from the rest of its read
  const snapshot = submission.read?.snapshot ?? submission.read?.awaitingUid ?? null
  const key = snapshot ? `${submission.cardId}:${submission.read!.parserVer}` : null
  const [drawn, setDrawn] = useState<{ key: string; build: CardBuild | null; error: string | null } | null>(null)
  const { ref, width } = useWidth()
  useEffect(() => {
    if (!snapshot || !key) return
    let live = true
    loadPendingCard({ buildId: submission.buildId ?? submission.cardId, snapshot }).then(
      (build) => { if (live) setDrawn({ key, build, error: null }) },
      (error: unknown) => { if (live) setDrawn({ key, build: null, error: error instanceof CardBuildError ? error.message : errorText(error) }) })
    return () => { live = false }
  }, [submission.buildId, submission.cardId, key, snapshot])

  if (!snapshot) return <p className="quiet">nothing was read off this card</p>
  const shown = drawn?.key === key ? drawn : null
  return (
    <>
    {snapshot.weapon.id ? null : <p className="quiet">no weapon read, so it's drawn with the board's top weapon</p>}
    <div ref={ref} className="stf-fit" style={{ height: width ? 720 * (width / CARD_WIDTH) : undefined }}>
      {shown?.build && width ? (
        <div className="fcard" style={{ zoom: width / CARD_WIDTH }}>
          <LbCard build={shown.build} score={null} damage={null} holder={{ name: snapshot.name, uid: snapshot.uid || null }} />
        </div>
      ) : shown?.error ? <p className="quiet">{shown.error}</p> : <AppLdrVrly mode="inline" text="drawing the card..." />}
    </div>
    </>
  )
}

const SKILLS: Array<[string, string]> = [['normalAttack', 'Basic'], ['resonanceSkill', 'Skill'], ['forteCircuit', 'Forte'],
  ['resonanceLiberation', 'Liberation'], ['introSkill', 'Intro']]

type Draft = Record<string, string>

// the fields staff can fill in, from the stored build
function draftOf(snapshot: BuildSnapshot): Draft {
  const draft: Draft = { name: snapshot.name ?? '', level: String(snapshot.resonator.level ?? ''), weapon: snapshot.weapon.id ?? '',
    weaponLevel: String(snapshot.weapon.level ?? '') }
  for (const [key] of SKILLS) if (key in snapshot.resonator.skillLevels) draft[`skill:${key}`] = String(snapshot.resonator.skillLevels[key] ?? '')
  return draft
}

// the changed fields as a request, or the reason it cannot be sent
function detailsOf(draft: Draft, stored: Draft): StaffBuildDetails | string {
  const details: StaffBuildDetails = {}
  const whole = (value: string, max: number, what: string) => {
    const n = Number(value)
    if (!/^\d+$/.test(value) || n < 1 || n > max) throw new Error(`${what} is a whole number from 1 to ${max}`)
    return n
  }
  try {
    for (const [field, raw] of Object.entries(draft)) {
      const value = raw.trim()
      if (value === stored[field] || (!value && !stored[field])) continue
      if (field === 'name') {
        if (!value) return 'a name can be changed, not cleared'
        details.name = value
      } else if (field === 'weapon') {
        if (!value) return 'a weapon can be changed, not cleared'
        details.weaponId = value
      } else if (field === 'level') details.level = whole(value, 90, 'the resonator level')
      else if (field === 'weaponLevel') details.weaponLevel = whole(value, 90, 'the weapon level')
      else {
        const key = field.slice('skill:'.length)
        details.skillLevels = { ...details.skillLevels, [key]: whole(value, 10, `${SKILLS.find(([k]) => k === key)?.[1] ?? key}'s level`) }
      }
    }
  } catch (error) {
    return (error as Error).message
  }
  return Object.keys(details).length ? details : 'nothing changed'
}

// read again, score again, and fill in the fields scoring maxes
function Fixes({ submission }: { submission: StaffSubmissionResponse }) {
  const build = submission.build!
  const stored = draftOf(build.snapshot)
  const seed = JSON.stringify(stored)
  // reseeded when the stored build changes (a save, a re-read)
  const [draft, setDraft] = useState<{ seed: string; values: Draft }>({ seed, values: stored })
  if (draft.seed !== seed) setDraft({ seed, values: stored })
  const [busy, setBusy] = useState(false)
  const changed = detailsOf(draft.values, stored)
  const weaponType = getResById(build.snapshot.resonator.id)?.weaponType
  const weapons = weaponType ? listWpnsByTy(weaponType).map((weapon) => ({ value: weapon.id, label: weapon.name, icon: weapon.icon })) : []

  const run = (work: Promise<unknown>, done: string, sent?: () => void) => {
    setBusy(true)
    work.then(() => {
      sent?.()
      notify(done)
      void invalidate(lbKeys.staffBuildSubmission(build.id))
      void invalidateLb()
    }, failed).finally(() => setBusy(false))
  }
  const field = (key: string, label: string, wide = false) => {
    const missing = !stored[key]
    return (
      <label key={key} className={`stf-fill-f${wide ? ' wide' : ''}${missing ? ' missing' : ''}`}>
        <span>{label}{missing ? <em>missing</em> : null}</span>
        <input value={draft.values[key] ?? ''} inputMode={wide ? undefined : 'numeric'} maxLength={wide ? 32 : 2} aria-label={label}
          onChange={(event) => setDraft({ seed, values: { ...draft.values, [key]: event.target.value } })} />
      </label>
    )
  }

  return (
    <div className="stf-fix">
      <div className="stf-fix-acts">
        <button type="button" className="act" disabled={busy || !submission.imageKept || submission.status === 'blocked'}
          title={!submission.imageKept ? "the card's image was erased" : submission.status === 'blocked' ? 'the submission is blocked' : undefined}
          onClick={() => run(lbApi.staff.reread(submission.cardId), messages.rereadQueued, () => awaitRead(submission))}>Read again</button>
        <button type="button" className="act" disabled={busy || build.removed}
          onClick={() => run(lbApi.staff.rescore(build.id), messages.rescoreQueued)}>Score again</button>
      </div>
      <h5>Fill in</h5>
      <div className="stf-fill">
        {field('name', 'Player name', true)}
        {field('level', 'Resonator Lv')}
        <label className={`stf-fill-f wide${stored.weapon ? '' : ' missing'}`}>
          <span>Weapon{stored.weapon ? null : <em>missing</em>}</span>
          <Select value={draft.values.weapon ?? ''} options={weapons} placeholder="Pick a weapon" ariaLabel="Weapon"
            onChange={(value) => setDraft({ seed, values: { ...draft.values, weapon: value } })} />
        </label>
        {field('weaponLevel', 'Weapon Lv')}
        {SKILLS.filter(([key]) => `skill:${key}` in stored).map(([key, label]) => field(`skill:${key}`, label))}
      </div>
      <div className="stf-acts">
        {typeof changed === 'string' && changed !== 'nothing changed' ? <span className="bad">{changed}</span> : null}
        <button type="button" className="act go" disabled={busy || typeof changed === 'string'}
          onClick={() => typeof changed !== 'string' && run(lbApi.staff.fillIn(build.id, changed), messages.filledIn)}>Save</button>
      </div>
    </div>
  )
}

// verify or hide a build read from an uploaded image
function Verify({ build, onDone }: { build: NonNullable<StaffSubmissionResponse['build']>; onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const run = (work: Promise<unknown>, done: string) => {
    setBusy(true)
    work.then(() => {
      notify(done)
      onDone?.()
      void invalidateLb()
    }, failed).finally(() => setBusy(false))
  }
  return (
    <div className="stf-fix">
      <h5>{build.verified ? 'Verified by staff' : 'Unverified'}</h5>
      <div className="stf-acts">
        {build.verified ? <button type="button" className="act" disabled={busy}
          onClick={() => run(lbApi.staff.verify(build.id, false), messages.unverified)}>Unverify</button> : <>
          <button type="button" className="act" disabled={busy} onClick={() => run(lbApi.staff.hide(build.id), messages.staffHidden)}>Hide build</button>
          <button type="button" className="act go" disabled={busy} onClick={() => run(lbApi.staff.verify(build.id, true), messages.verified)}>Verify build</button></>}
      </div>
    </div>
  )
}

// staff enter a refused submission's uid from its card image, which creates the build and moves the report to it
function UidFix({ submission }: { submission: StaffSubmissionResponse }) {
  const guess = submission.read?.awaitingUid?.uid ?? ''
  const [uid, setUid] = useState(/^\d{9}$/.test(guess) ? guess : '')
  const [busy, setBusy] = useState(false)
  const clean = uid.replace(/\s+/g, '')
  const valid = /^[1-9]\d{8}$/.test(clean)
  const place = () => {
    setBusy(true)
    lbApi.staff.setUid(submission.cardId, clean).then(() => {
      notify(messages.movedTo(clean))
      void invalidate(lbKeys.staff())
      void invalidateLb()
    }, failed).finally(() => setBusy(false))
  }
  return (
    <div className="stf-fix">
      <h5>Enter UID</h5>
      <p className="stf-fix-note">{/^\d{9}$/.test(guess) ? `the reads disagreed, best guess ${guess}` : "couldn't read the UID"}</p>
      <div className="stf-fill">
        <label className="stf-fill-f wide missing">
          <span>UID<em>missing</em></span>
          <input value={uid} inputMode="numeric" maxLength={11} aria-label="UID" onChange={(event) => setUid(event.target.value)} />
        </label>
      </div>
      <div className="stf-acts">
        {clean && !valid ? <span className="bad">a UID is 9 digits</span> : null}
        <button type="button" className="act go" disabled={busy || !valid} onClick={place}>Place build</button>
      </div>
    </div>
  )
}

export function ReadCheck({ buildId, submissionId = null, fixes = false, start = false, original = false, onDone }: { buildId: string | null; submissionId?: string | null; fixes?: boolean
  // open at once
  start?: boolean
  // the original image
  original?: boolean
  // the build was verified, unverified or hidden
  onDone?: () => void }) {
  // open state per report subject, starting closed. a submission report is keyed by its submission, so it stays open
  // when entering the uid creates its build
  const subject = submissionId ?? buildId ?? ''
  const [openFor, setOpenFor] = useState<string | null>(start ? subject : null)
  const open = openFor === subject
  const read = useQuery({ queryKey: buildId ? lbKeys.staffBuildSubmission(buildId) : lbKeys.staffSubmission(subject),
    queryFn: () => buildId ? lbApi.staff.buildSubmission(buildId) : lbApi.staff.submission(subject), enabled: open && !!subject,
    refetchInterval: (query) => readAwaited(query.state.data) ? READ_POLL_MS : false })
  const submission = read.data
  const doubts = submission?.read ? [...submission.read.confidence.flags ?? [],
    ...(submission.read.confidence.review ?? []).map(({ slot, key }) => `echo ${slot + 1} ${key} corrected`)] : []

  const upload = submission?.source === 'upload'

  if (!open) return <button type="button" className="lk" onClick={() => setOpenFor(subject)}>{original ? 'See original' : 'Compare with the card'}</button>
  const shut = original ? <button type="button" className="lk" onClick={() => setOpenFor(null)}>Hide original</button> : null
  if (read.error) return <>{shut}<p className="quiet">{errorText(read.error)}</p></>
  if (!submission) return <>{shut}<AppLdrVrly mode="inline" text="fetching the card..." /></>
  return (
    <div className="stf-card">
      {shut}
      <p className="stf-card-meta">
        submission {submission.cardId}, {upload ? 'uploaded' : 'drawn'} {dayText(submission.drawnAt)}{submission.read ? `, read by ${submission.read.parserVer}` : ''}
        {submission.status !== 'read' ? `, ${submission.rejectReason ?? submission.status}` : ''}
        {doubts.length ? <><br />{doubts.join(', ')}</> : null}
      </p>
      {original ? null : <h5>{upload ? 'Uploaded image' : 'Kuro card'}</h5>}
      {submission.imageKept
        ? <img className="stf-kuro" src={lbApi.staff.cardImageUrl(submission.cardId)} alt={`Card ${submission.cardId}`} />
        : <p className="quiet">the card's image is gone</p>}
      {original ? null : <><h5>As read</h5><AsRead submission={submission} /></>}
      {upload && submission.build && !submission.build.removed ? <Verify build={submission.build} onDone={onDone} /> : null}
      {fixes && submission.build ? <Fixes submission={submission} /> : null}
      {fixes && !submission.build && submission.status === 'rejected' && submission.rejectReason === 'uid_unreadable' && submission.read?.awaitingUid
        ? <UidFix submission={submission} /> : null}
    </div>
  )
}
