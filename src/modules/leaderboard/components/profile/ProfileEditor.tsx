/*
  Author: Runor Ewhro
  description: the in-place profile editor: the page itself takes the edits (ProfileHeader), and below it the viewer's
               board row and profiles-list row preview the result.
*/

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PlayerProfileResponse, ProfileListRow } from '@/domain/leaderboard/api'
import { lbq } from '../../api/queries'
import { scaleStat } from '../../model/format'
import { fromBoard, type Row } from '../../model/listed'
import { changes, draftLook, editDraft, endDraft, saveDraft, useDraftState, type Draft } from '../../state/profileDraft'
import { BuildHead, BuildRow } from '../build/BuildRow'
import { PlayerCard } from '../Preview'
import { Band } from '../../views/ProfilesView'
import { said } from '../../chrome/toasts'
import { secondAccent } from './Angel'
import { HueLine, type Bead } from './ProfileLook'

const nothing = () => {}

// the viewer's ranked build that others can see on the busiest board, where the most people meet their name
function bestRow(rows: Row[]): Row | null {
  return rows.filter((x) => x.rank != null && !x.hidden).sort((a, b) => b.total - a.total || a.rank! - b.rank!)[0] ?? null
}

// the viewer's row on that build's board between its neighbours, with their hover card open beside their name
function OnBoard({ profile, rows }: { profile: PlayerProfileResponse; rows: Row[] }) {
  const best = bestRow(rows)
  const read = useQuery({ ...lbq.board({ resonatorId: best?.resonatorId ?? '', offset: Math.max(0, (best?.rank ?? 1) - 2), limit: 3 }), enabled: Boolean(best) })
  const around = read.data?.rows.map((r) => fromBoard(best!.resonatorId, read.data!.total, r)) as Row[] | undefined
  // until the board answers, and when the build is not on it, the viewer's row shows alone; a look of null marks it
  // as listed, so it wears the profile's look as a board row does
  const shown: Row[] = around?.some((x) => x.buildId === best?.buildId) ? around : best ? [{ ...best, look: null }] : []
  const box = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number; pad: number } | null>(null)

  // the card sits where the pointer would leave it, just past the name, and the slice makes room for it
  useLayoutEffect(() => {
    const el = box.current, cd = card.current
    if (!el || !cd) return
    const place = () => {
      const nm = el.querySelector('.row.me > .nm') ?? el.querySelector('.row.me')
      if (!nm) return
      const b = el.getBoundingClientRect(), r = nm.getBoundingClientRect()
      const top = r.bottom - b.top + 8
      const next = { left: Math.round(r.left - b.left + 28), top: Math.round(top), pad: Math.max(0, Math.round(top + cd.offsetHeight - el.offsetHeight + 16)) }
      setAt((was) => was && was.left === next.left && was.top === next.top && was.pad === next.pad ? was : next)
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    ro.observe(cd)
    return () => ro.disconnect()
  }, [shown.length])

  if (!best) return <p className="pfs-none">your name shows on a board once one of your builds is ranked</p>
  return (
    <div ref={box} className="pfs-board" style={{ marginBottom: at?.pad ?? 0 }}>
      <BuildHead o={{}} stat={scaleStat(best.resonatorId)} />
      {shown.map((x, i) => <BuildRow key={x.buildId} x={x} i={i} open={false} onToggle={nothing} mine={x.buildId === best.buildId} cls={x.buildId === best.buildId ? undefined : 'pfs-dim'} />)}
      <div ref={card} className="pvc on pfs-pvc" style={at ? { left: at.left, top: at.top } : { visibility: 'hidden' }}>
        <div className="pvc-in"><PlayerCard who={{ uid: profile.uid, buildId: best.buildId }} name={profile.name} /></div>
      </div>
    </div>
  )
}

// the viewer's row in the profiles list, as the list would draw it from the draft
function InProfiles({ profile, rows, draft }: { profile: PlayerProfileResponse; rows: Row[]; draft: Draft }) {
  const x: ProfileListRow = {
    uid: profile.uid, buildId: rows[0]?.buildId ?? '', name: profile.name, region: profile.region, builds: rows.length,
    resonators: rows.slice(0, 3).map((r) => r.resonatorId), firstSeenAt: profile.firstSeenAt ?? 0,
    lastSeenAt: rows.reduce((t, r) => Math.max(t, r.at), profile.firstSeenAt ?? 0), look: draftLook(draft, Boolean(profile.angel)),
    bio: draft.bio.trim() || null,
  }
  return <div className="pix-list pfs-list"><Band x={x} own /></div>
}

function Dock({ angel, onSaved }: { angel: boolean; onSaved: (message: string) => void }) {
  const s = useDraftState()
  const d = s.draft
  const n = changes(s)
  // the theme's accent is used for an unset one; read off the page once
  const [theme] = useState(() => {
    const v = getComputedStyle(document.querySelector('.lbs') ?? document.documentElement).getPropertyValue('--accent').trim()
    return /^#[0-9a-f]{6}$/i.test(v) ? v : '#f5a742'
  })
  const save = async () => { const r = await saveDraft(); if (r) onSaved(r.review ? said.profileSavedInReview : said.profileSaved) }
  const live = useRef(save)
  useEffect(() => { live.current = save })

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void live.current(); return }
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Escape leaves a field first; outside one it stops editing
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) { el.blur(); return }
      endDraft()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  if (!d) return null
  const beads: Bead[] = [{ key: 'accent', label: 'Accent', value: d.accent, unset: theme, none: 'Theme accent' }]
  if (angel) beads.push({ key: 'accent2', label: 'Second accent', value: d.accent2, unset: secondAccent(d.accent ?? '#f5a742'), none: 'Turned from the first' })
  const busy = s.busy
  return (
    <div className="pfe-dock" role="toolbar" aria-label="Profile editing">
      <HueLine beads={beads} onChange={(key, hex) => editDraft({ [key]: hex })} />
      <i className="pfe-sep" aria-hidden="true" />
      <span className={`pfe-n${s.note ? ' bad' : n ? ' dirty' : ''}`} role={s.note ? 'alert' : 'status'}>
        {s.note ?? (busy === 'avatar' || busy === 'banner' ? `uploading ${busy}` : n ? `${n} change${n > 1 ? 's' : ''}` : 'no changes')}</span>
      <button type="button" className="pfe-b" onClick={endDraft}>Cancel</button>
      <button type="button" className="pfe-b go" disabled={busy != null} onClick={() => void save()}>{busy === 'save' ? 'Saving' : 'Save'}</button>
    </div>
  )
}

export function ProfileEditor({ profile, rows, onSaved }: {
  // the profile with the draft applied
  profile: PlayerProfileResponse
  rows: Row[]
  onSaved: (message: string) => void
}) {
  const { draft } = useDraftState()
  if (!draft) return null
  return (
    <>
      <section className="pfs" aria-label="Where your profile shows">
        <p className="pfs-cap">on a board</p>
        <OnBoard profile={profile} rows={rows} />
        <p className="pfs-cap">in profiles</p>
        <InProfiles profile={profile} rows={rows} draft={draft} />
      </section>
      <Dock angel={Boolean(profile.angel)} onSaved={onSaved} />
    </>
  )
}
