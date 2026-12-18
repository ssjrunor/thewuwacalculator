/*
  Author: Runor Ewhro
  description: the in-place profile editor, with previews of the viewer's board row and profiles row.
*/

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { PlayerProfileResponse, ProfileListRow } from '@/domain/leaderboard/api'
import { lbq } from '../core/api/queries'
import { scaleStat } from '../core/game'
import { fromBoard, type Row } from '../core/rows'
import { lookOf } from '../people/look'
import { changes, editDraft, endDraft, saveDraft, useDraftState, type Draft } from '../people/draft'
import { BuildHead } from '../build/cells'
import { BuildRow } from '../build/BuildRow'
import { PlayerCard } from '../people/PlayerCard'
import { ProfileRow } from '../people/ProfileRow'
import { messages } from '../core/toasts'
import { secondAccent } from '../people/Angel'
import { HueSlider, type AccentOption } from './ProfileLook'

const nothing = () => {}

// the viewer's ranked, visible build on the busiest board
function bestRow(rows: Row[]): Row | null {
  return rows.filter((x) => x.rank != null && !x.hidden).sort((a, b) => b.total - a.total || a.rank! - b.rank!)[0] ?? null
}

// the viewer's row on that build's board between its neighbours, with their hover card open beside their name
function OnBoard({ profile, rows }: { profile: PlayerProfileResponse; rows: Row[] }) {
  const best = bestRow(rows)
  const read = useQuery({ ...lbq.board({ resonatorId: best?.resonatorId ?? '', offset: Math.max(0, (best?.rank ?? 1) - 2), limit: 3 }), enabled: Boolean(best) })
  const around = read.data?.rows.map((r) => fromBoard(best!.resonatorId, read.data!.total, r)) as Row[] | undefined
  // the viewer's row alone until the board loads, or when the build is not on it; a null look marks a listed row
  const shown: Row[] = around?.some((x) => x.buildId === best?.buildId) ? around : best ? [{ ...best, look: null }] : []
  const box = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number; pad: number } | null>(null)

  // position the card just past the name, as a hover does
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

// the viewer's row in the profiles list, from the draft
function InProfiles({ profile, rows, draft }: { profile: PlayerProfileResponse; rows: Row[]; draft: Draft }) {
  const x: ProfileListRow = {
    uid: profile.uid, buildId: rows[0]?.buildId ?? '', name: profile.name, region: profile.region, builds: rows.length,
    resonators: rows.slice(0, 3).map((r) => r.resonatorId), firstSeenAt: profile.firstSeenAt ?? 0,
    lastSeenAt: rows.reduce((t, r) => Math.max(t, r.at), profile.firstSeenAt ?? 0), look: lookOf(draft, Boolean(profile.angel)),
    bio: draft.bio.trim() || null,
  }
  return <div className="pix-list pfs-list"><ProfileRow x={x} own /></div>
}

function EditorBar({ angel, onSaved }: { angel: boolean; onSaved: (message: string) => void }) {
  const s = useDraftState()
  const d = s.draft
  const n = changes(s)
  // use the theme's accent for an unset one, read from the page once
  const [theme] = useState(() => {
    const v = getComputedStyle(document.querySelector('.lbs') ?? document.documentElement).getPropertyValue('--accent').trim()
    return /^#[0-9a-f]{6}$/i.test(v) ? v : '#f5a742'
  })
  const save = async () => { const r = await saveDraft(); if (r) onSaved(r.review ? messages.profileSavedInReview : messages.profileSaved) }
  const live = useRef(save)
  useEffect(() => { live.current = save })

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void live.current(); return }
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Escape leaves a focused field first, then ends editing
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) { el.blur(); return }
      endDraft()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // a class on the body moves the page's bottom controls while the dock is open (.pfe-docked in
  // pages/leaderboard/profile.css), because a :has() on the body is evaluated on every page change
  const editing = d != null
  useEffect(() => {
    if (!editing) return
    document.body.classList.add('pfe-docked')
    return () => document.body.classList.remove('pfe-docked')
  }, [editing])

  if (!d) return null
  const accents: AccentOption[] = [{ key: 'accent', label: 'Accent', value: d.accent, unset: theme, none: 'Theme accent' }]
  if (angel) accents.push({ key: 'accent2', label: 'Second accent', value: d.accent2, unset: secondAccent(d.accent ?? '#f5a742'), none: 'Turned from the first' })
  const busy = s.busy
  return (
    <div className="pfe-dock" role="toolbar" aria-label="Profile editing">
      <HueSlider accents={accents} onChange={(key, hex) => editDraft({ [key]: hex })} />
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
      <EditorBar angel={Boolean(profile.angel)} onSaved={onSaved} />
    </>
  )
}
