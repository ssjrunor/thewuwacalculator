/*
  Author: Runor Ewhro
  description: a player's profile header: identity, banner and the reel of their builds across boards.
*/

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, ImageUp, PenLine, RotateCcw, Trash2 } from 'lucide-react'
import { getBuildEvaluationGrade, getBuildEvaluationTone } from '@/modules/simulation/model/buildEvaluationDisplay'
import { dayText, grp, initialOf, resFace, resName, wpnOf } from '../../model/format'
import { reduced, runOf, share, teammates, unrankedWord, wouldBe, type Row } from '../../model/listed'
import { Ib } from '../IconButtons'
import { BoardRef } from '../Ref'
import { khCell, khMate, khWeapon } from '../build/KitHover'
import { Framed } from './Framed'
import { AngelGlass, AngelLight, AngelMark, angelVars } from './Angel'
import { formatTruncCompact } from '@/shared/lib/number'
import { DISPLAY_NAME_MAX, clipDisplayName, type ImageFrame } from '@/domain/leaderboard/documents'
import { MAX, type Pic } from '../../state/profileDraft'
import { LinksEdit, TypeOver, ZoomLine, frameKeys, useFrameDrag } from './ProfileLook'

// the header as its owner edits it in place
export interface HeaderEdit {
  // the typed display name; empty shows the in-game name, as the page will
  name: string
  onName: (name: string) => void
  bio: string
  onBio: (bio: string) => void
  links: Array<{ label: string; url: string }>
  onLinks: (links: Array<{ label: string; url: string }>) => void
  onFeature: (buildId: string) => void
  onFrame: (pic: Pic, frame: ImageFrame | null) => void
  onPick: (pic: Pic) => void
  onClear: (pic: Pic) => void
  // a picture uploading, or waiting for staff
  status: Record<Pic, 'uploading' | 'review' | null>
}

const STATUS = { uploading: 'uploading', review: 'in review' }

// one build as a ribbon: the ribbon opens its row below, its name links to the board and its kit opens kit hovers
// while editing, a ribbon is picked or unpicked as featured instead, and a picked one shows its place
function Ribbon({ x, on, onOpen, pick }: { x: Row; on: boolean; onOpen: () => void; pick?: number | null }) {
  const weapon = wpnOf(x.scenario?.weaponId ?? x.weaponId ?? '')
  const mates = x.scenario ? teammates({ resonatorId: x.resonatorId, scenario: x.scenario }) : []
  const grade = x.score != null ? getBuildEvaluationGrade(x.score) : null
  const bar = x.rank != null ? (1 - (x.rank - 1) / Math.max(1, x.total)) * 100 : 0
  const title = [grade, x.rank != null ? `#${grp(x.rank)} of ${grp(x.total)}` : unrankedWord(x), wouldBe(x) && `would be ${wouldBe(x)}`].filter(Boolean).join(', ')
  // kit hovers read the build and scenario from the cell; a build with no scenario shows its weapon plain
  const cell = x.scenario ? khCell(x.buildId, x.scenario.id, x.resonatorId, x.scenario.members) : {}
  const hover = Boolean(x.scenario)
  return (
    <div className={`pfb-rb${x.rank === 1 ? ' one' : ''}${on ? ' on' : ''}${pick !== undefined ? ' pick' : ''}${pick != null ? ' ft' : ''}`} data-b={x.buildId}
      style={{ '--p': `${bar.toFixed(1)}%`, '--g': x.score != null ? getBuildEvaluationTone(x.score).color : 'var(--dim)' } as CSSProperties}>
      {pick !== undefined
        ? <button type="button" className="pfb-rb-go" onClick={onOpen} title={title} aria-pressed={pick != null}
          aria-label={pick != null ? `Featured ${pick + 1}: ${resName(x.resonatorId)}, click to unfeature` : `Feature ${resName(x.resonatorId)}`} />
        : <button type="button" className="pfb-rb-go" onClick={onOpen} title={title} aria-label={`Open ${resName(x.resonatorId)} in the list`} />}
      {pick != null ? <b className="pfb-rb-n" aria-hidden="true">{pick + 1}</b> : null}
      <img className="f" src={resFace(x.formId)} alt="" />
      <span className="pfb-rb-rk">{x.rank != null ? x.total ? <>{share(x.rank, x.total)}<small>%</small></> : `#${grp(x.rank)}` : unrankedWord(x)}</span>
      <span className="pfb-rb-sc">{x.score != null ? <>{formatTruncCompact(x.score, 1)}<small>%</small></> : '-'}</span>
      <span className="pfb-rb-more"><span>
        <span className="nm"><BoardRef id={x.resonatorId}>{resName(x.resonatorId)}</BoardRef></span>
        {x.rank != null && x.total ? <span className="t">#{grp(x.rank)} of {grp(x.total)}</span> : wouldBe(x) ? <span className="t">would be {wouldBe(x)}</span> : null}
        <span className="kit" {...cell}>
          {mates.map((id) => <img key={id} src={resFace(id)} alt={resName(id)} {...(hover ? khMate(id) : {})} />)}
          {weapon?.icon ? <img className="w" src={weapon.icon} alt={weapon.name} {...(hover ? khWeapon(weapon.id) : {})} /> : null}
        </span>
        {x.dpr != null ? <span className="d"><b>{grp(x.dpr)}</b> DPR</span> : null}
      </span></span>
      <i className="pfb-rb-bar" />
    </div>
  )
}

export function ProfileHeader({ angel, accent, avatar, banner, avatarFrame, bannerFrame, name, ign, joined, meta, bio, links, pinnedBy, tools, rows, featured, open, onOpen, onEditFeatured, edit = null }: {
  // an angel's profile: the head becomes their nameplate bar, with their second accent (null derives one)
  angel: { accent2: string | null } | null
  // the player's accent, or the theme's when unset
  accent: string | null
  avatar: string | null
  banner: string | null
  // where each image sits in its frame
  avatarFrame?: ImageFrame | null
  bannerFrame?: ImageFrame | null
  name: string
  // the in-game name, when the display name differs from it
  ign: string | null
  // when the uid was first seen; null when unknown
  joined: number | null
  // server, uid and copy
  meta: ReactNode
  bio: string | null
  links: ReactNode
  // null when the count is private
  pinnedBy: number | null
  tools: ReactNode
  rows: Row[]
  featured: string[]
  open: string | null
  onOpen: (buildId: string) => void
  onEditFeatured: (() => void) | null
  // the owner editing in place
  edit?: HeaderEdit | null
}) {
  // featured lead; every board without a featured build follows with its best (runOf, shared with the hover card).
  // while editing, every build follows, so any can be featured
  const { picked, run } = runOf(rows, featured, (x) => x.at)
  const shown = edit ? [...run, ...rows.filter((x) => !run.includes(x)).sort((a, b) => (b.score ?? -1) - (a.score ?? -1))] : run
  const boards = new Set(shown.map((x) => x.resonatorId)).size
  const shownKey = shown.map((x) => x.buildId).join()
  const reel = useRef<HTMLDivElement>(null)
  // whether the reel overflows, and whether it sits at either end
  const [edge, setEdge] = useState({ over: false, start: true, end: true })
  const measure = () => {
    const el = reel.current
    if (!el) return
    const next = { over: el.scrollWidth > el.clientWidth + 1, start: el.scrollLeft < 4, end: el.scrollLeft + el.clientWidth > el.scrollWidth - 4 }
    setEdge((was) => was.over === next.over && was.start === next.start && was.end === next.end ? was : next)
  }
  // while picking, a picked ribbon moves to the front and the reel holds still under the pointer
  const held = useRef(0)
  const picking = Boolean(edit)
  const pickKey = picking ? featured.join() : ''
  useLayoutEffect(() => {
    const el = reel.current
    if (picking && el) el.scrollLeft = held.current
  }, [pickKey, picking])
  const measured = useRef(measure)
  useEffect(() => { measured.current = measure })
  useEffect(() => {
    const el = reel.current
    if (!el) return
    const ro = new ResizeObserver(() => measured.current())
    ro.observe(el)
    for (const child of el.children) ro.observe(child)
    return () => ro.disconnect()
  }, [shownKey])
  // a row opened from the list brings its ribbon into the reel's view
  useEffect(() => {
    const el = reel.current
    const rb = open && el ? el.querySelector<HTMLElement>(`[data-b="${CSS.escape(open)}"]`) : null
    if (!el || !rb) return
    const left = rb.offsetLeft - el.offsetLeft, right = left + rb.offsetWidth
    if (left >= el.scrollLeft && right <= el.scrollLeft + el.clientWidth) return
    el.scrollTo({ left: left - el.clientWidth / 2 + rb.offsetWidth / 2, behavior: reduced() ? 'auto' : 'smooth' })
  }, [open])
  // the banner moves from anywhere on the head that is not a word, a control or the avatar; the avatar moves in its
  // frame
  const head = useRef<HTMLElement | null>(null)
  const avBox = useRef<HTMLSpanElement | null>(null)
  const banEl = () => head.current?.querySelector<HTMLElement>('.pfb-ban') ?? null
  const avEl = () => avBox.current?.querySelector<HTMLElement>('.pfb-av.frm') ?? null
  const banDrag = useFrameDrag({ on: Boolean(edit && banner), frame: bannerFrame ?? null, frameEl: banEl, onChange: (f) => edit?.onFrame('banner', f),
    skip: '.pfb-name, .pfb-avw, .pfb-act, .pfb-reel, .pfe-bar, button, a, input, textarea' })
  const avDrag = useFrameDrag({ on: Boolean(edit && avatar), frame: avatarFrame ?? null, frameEl: avEl, onChange: (f) => edit?.onFrame('avatar', f),
    round: true, wheel: true, skip: '.pfe-avt' })
  const headRef = (el: HTMLElement | null) => { head.current = el; banDrag.ref(el) }
  const avRef = (el: HTMLSpanElement | null) => { avBox.current = el; avDrag.ref(el) }
  const pointOf = (el: HTMLElement | null) => el ? { x: parseFloat(getComputedStyle(el).getPropertyValue('--fx')) || 50, y: parseFloat(getComputedStyle(el).getPropertyValue('--fy')) || 50, zoom: 1 } : null

  const step = (d: number) => {
    const el = reel.current
    if (el) el.scrollBy({ left: d * el.clientWidth * .7, behavior: reduced() ? 'auto' : 'smooth' })
  }
  // an angel's avatar is under glass, lit by their banner
  const face = avatar ? <Framed className="pfb-av" src={avatar} frame={avatarFrame}>{angel ? <AngelGlass src={avatar} frame={avatarFrame} banner={banner} /> : null}</Framed>
    : <span className="pfb-av mono">{initialOf(name)}</span>
  const photo = angel ? <span className="pfb-pho">{face}<AngelLight /></span> : face
  // the name as it reads; while editing, typed over in place, showing the in-game name while it is empty
  const title = (shown: string) => <h1 className={edit && !edit.name.trim() ? 'pfe-ph' : undefined}>{shown || name}</h1>
  const nameEl = edit ? <TypeOver value={edit.name} label="Display name" max={DISPLAY_NAME_MAX * 2} onChange={(v) => edit.onName(clipDisplayName(v))} render={title} /> : title(name)
  const bioEl = edit ? <TypeOver value={edit.bio} label="Signature" max={MAX.bio} multiline onChange={edit.onBio}
    render={(shown) => <p className={`pfb-bio${edit.bio ? '' : ' pfe-ph'}`}>{shown || 'a line about you or your builds'}</p>} />
    : bio ? <p className="pfb-bio">{bio}</p> : null
  const picTools = (pic: Pic, has: boolean, label: string) => edit ? <>
    <button type="button" onClick={() => edit.onPick(pic)} aria-label={has ? `Replace ${label}` : `Add ${label}`} title={has ? `Replace ${label}` : `Add ${label}`}><ImageUp aria-hidden="true" /></button>
    {has ? <button type="button" onClick={() => edit.onFrame(pic, null)} aria-label={`Reset ${label} framing`} title="Reset framing"><RotateCcw aria-hidden="true" /></button> : null}
    {has ? <button type="button" onClick={() => edit.onClear(pic)} aria-label={`Remove ${label}`} title={`Remove ${label}`}><Trash2 aria-hidden="true" /></button> : null}
  </> : null
  return (
    <section ref={headRef} className={`pfb${angel ? ' ang' : ''}${banner ? ' pic' : ''}${edit ? ' pfe' : ''}${banDrag.moving ? ' pfe-moving' : ''}`}
      style={{ ...(accent ? { '--me': accent } : {}), ...(angel ? angelVars(accent, angel.accent2) : {}) } as CSSProperties}>
      <div className="pfb-art" aria-hidden>{banner ? <><Framed className="pfb-ban" src={banner} frame={bannerFrame} /><i className="pfb-veil" /></> : null}</div>
      {edit ? (
        <div className="pfe-bar" role="group" aria-label="Banner">
          <span>banner{edit.status.banner ? <em>{STATUS[edit.status.banner]}</em> : null}</span>
          {banner ? <ZoomLine label="Banner" frame={bannerFrame ?? null} fallback={() => pointOf(banEl())} onChange={(f) => edit.onFrame('banner', f)} /> : null}
          {picTools('banner', Boolean(banner), 'banner')}
        </div>
      ) : null}
      <div className="pfb-id">
        {edit ? (
          <span ref={avRef} className={`pfb-avw${avDrag.moving ? ' pfe-moving' : ''}`} tabIndex={avatar ? 0 : -1} role={avatar ? 'group' : undefined}
            aria-label={avatar ? 'Avatar: drag or use the arrow keys to move it, the wheel or + and - to zoom, double-click to reset' : undefined}
            onKeyDown={(event) => { if (avatar) frameKeys(avatarFrame ?? null, () => pointOf(avEl()), (f) => edit.onFrame('avatar', f))(event) }}>
            {avatar ? photo : <button type="button" className="pfe-avadd" onClick={() => edit.onPick('avatar')} aria-label="Add avatar">{photo}</button>}
            <span className="pfe-avt">{edit.status.avatar ? <em>{STATUS[edit.status.avatar]}</em> : null}{picTools('avatar', Boolean(avatar), 'avatar')}</span>
          </span>
        ) : photo}
        <div className="pfb-name">
          <div className="pfb-hl">{angel ? <span className="pfb-nmw">{nameEl}<AngelMark /></span> : nameEl}{edit ? <LinksEdit links={edit.links} onChange={edit.onLinks} /> : links}</div>
          <div className="pfb-meta">{meta}{ign ? <span className="ign">aka {ign}</span> : null}{joined ? <span className="pfb-join">Joined {dayText(joined)}</span> : null}</div>
          {bioEl}
        </div>
        <div className="pfb-act">
          {pinnedBy != null ? <span className="pfb-pins"><b>{grp(pinnedBy)}</b> pin{pinnedBy > 1 ? 's' : ''} </span> : null}
          <div className="pfb-tools">{tools}</div>
        </div>
      </div>
      {shown.length || onEditFeatured || edit ? (
        <div className={`pfb-reel${edge.over ? ' over' : ''}${edge.start ? ' at-start' : ''}${edge.end ? ' at-end' : ''}`}>
          {edge.over ? <Ib icon={ChevronLeft} label="Earlier builds" className="pfb-step" onClick={() => step(-1)} /> : null}
          <div className="pfb-run" ref={reel} onScroll={() => { held.current = reel.current?.scrollLeft ?? 0; measure() }} role="group" aria-label={picked.length ? 'Featured and best builds' : 'Best builds'}>
            {shown.map((x) => edit
              ? <Ribbon key={x.buildId} x={x} on={false} onOpen={() => edit.onFeature(x.buildId)} pick={featured.includes(x.buildId) ? featured.indexOf(x.buildId) : null} />
              : <Ribbon key={x.buildId} x={x} on={open === x.buildId} onOpen={() => onOpen(x.buildId)} />)}
          </div>
          {edge.over ? <Ib icon={ChevronRight} label="More builds" className="pfb-step" onClick={() => step(1)} /> : null}
          {edit ? <span className="pfb-count">{featured.length} of {MAX.featured} featured</span> : edge.over ? <span className="pfb-count">{boards} boards</span> : null}
          {onEditFeatured && !edit ? <Ib icon={PenLine} label="Edit featured" className="pfb-edit" onClick={onEditFeatured} /> : null}
        </div>
      ) : null}
    </section>
  )
}
