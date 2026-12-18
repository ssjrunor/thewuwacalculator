/*
  Author: Runor Ewhro
  description: the card look editor: edits the look for all the viewer's builds of a resonator, with its layers,
               presets (including cards saved in the calculator) and image uploads.
*/

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Bookmark, Eye, Image as ImageIcon, PanelTop, Type, Upload, UserRound, X } from 'lucide-react'
import type { MediaItem } from '@/domain/leaderboard/api'
import type { CardDoc } from '@/domain/leaderboard/documents'
import { DEF_SHOWCASE_CARD_STYLE, DEF_SHOWCASE_HIDE, type ShowcaseCardHidden, type ShowcaseCardStyle } from '@/domain/entities/preferences'
import { CustomizeInspector, useSpineArt, type CustomizePane, type CustomizePanelProps } from '@/modules/simulation/api/cardCustomization'
import { DEFAULT_PORTRAIT_SURFACE, inkForSurface } from '@/modules/simulation/api/cardPresentation'
import AppLdrVrly from '@/shared/ui/AppLoaderOverlay'
import { queryClient } from '@/shared/lib/queryClient'
import { ConfirmHost } from '@/shared/ui/ConfirmationModal'
import { useConfirm } from '@/shared/hooks/useConfirmation'
import { useAppStore } from '@/application/state/index'
import { loadMgBlob } from '@/application/media/blobImageStore'
import { canonicalResonatorId, sharedResonatorId } from '@/domain/leaderboard/identity'
import { lbApi } from '../../core/api/client'
import { invalidateLb, lbKeys, lbq } from '../../core/api/queries'
import { errorText } from '../../core/errors'
import { dayText, pct1 } from '../../core/text'
import { resFace, resName } from '../../core/game'
import { fromPlayer, type Row } from '../../core/rows'
import { PrepareError, prepareImage } from '../../media/prepareImage'
import { useScope } from '../../core/scope'
import { closeLooks } from '../../viewer/looks'
import { loadCard, useComputed } from '../../build/cardLoad'
import { LbCard, lookHidden, lookImage, lookStyle } from '../../build/LbCard'
import { messages, notify, failed } from '../../core/toasts'

const DEFAULT_LOOK = { style: { ...DEF_SHOWCASE_CARD_STYLE }, hidden: { ...DEF_SHOWCASE_HIDE } } as CardDoc
const STATUS: Record<MediaItem['status'], string> = { pending: 'In review', approved: 'Approved', rejected: 'Rejected' }

type Layer = Exclude<CustomizePane, 'css'>
type Pane = Layer | 'presets' | 'uploads'
const LAYERS: Array<[Layer, string, ComponentType<{ className?: string }>]> = [
  ['type', 'Type', Type], ['marks', 'Marks', Eye], ['glass', 'Glass', PanelTop], ['portrait', 'Portrait', UserRound], ['backdrop', 'Backdrop', ImageIcon],
]
const MORE: Array<[Pane, string, ComponentType<{ className?: string }>]> = [['presets', 'Presets', Bookmark], ['uploads', 'Uploads', Upload]]
// the card's parts, measured at 992 x 720 and stored as fractions of it, because the card is sized in rem; the
// backdrop is the whole card
const ZONES: Array<[Layer, number, number, number, number]> = [
  ['backdrop', 0, 0, 992, 720], ['portrait', 6, 6, 330, 356], ['type', 20, 362, 318, 78], ['glass', 362, 44, 612, 390], ['marks', 10, 438, 972, 276],
]
const PANE_GAP = 12
type AppCard = { style: ShowcaseCardStyle; hidden: ShowcaseCardHidden }

// a calculator card image as a file: stored on this device, inline, or at an https link (fetched by the worker)
async function appImageFile(ref: string): Promise<File | null> {
  const fileOf = (blob: Blob) => new File([blob], 'image', { type: blob.type })
  if (ref.startsWith('upload:')) {
    const blob = await loadMgBlob(ref)
    return blob ? fileOf(blob) : null
  }
  if (ref.startsWith('data:image/')) return fileOf(await (await fetch(ref)).blob())
  if (/^https:\/\//i.test(ref)) return lbApi.linkedImage(ref)
  return null
}
const appImageCount = (card: AppCard) => [card.style.portraitImage, card.style.backdropImage].filter(Boolean).length

// a look in its stored form, without custom css
const docOf = (style: ShowcaseCardStyle, hidden: ShowcaseCardHidden): CardDoc => ({ style: { ...style, customCss: null }, hidden } as CardDoc)

// fields that differ between two looks, with unset equal to null
function changesOf(a: CardDoc, b: CardDoc): number {
  let n = 0
  for (const part of ['style', 'hidden'] as const) {
    const x = (a[part] ?? {}) as Record<string, unknown>, y = (b[part] ?? {}) as Record<string, unknown>
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (key === 'customCss') continue
      if (JSON.stringify(x[key] ?? null) !== JSON.stringify(y[key] ?? null)) n += 1
    }
  }
  return n
}

// each resonator once, by its best build: ranked by score, then the newest. a look covers every build of a resonator,
// so a rover with both forms shows both
function resonatorsOf(rows: Row[]): Row[] {
  const best = new Map<string, Row>()
  const mixed = new Set<string>()
  for (const x of rows) {
    const held = best.get(x.resonatorId)
    if (held && held.formId !== x.formId) mixed.add(x.resonatorId)
    if (!held || (x.score ?? -1) > (held.score ?? -1) || ((x.score ?? -1) === (held.score ?? -1) && x.at > held.at)) best.set(x.resonatorId, x)
  }
  return [...best.values()].map((x) => mixed.has(x.resonatorId) ? { ...x, formId: sharedResonatorId(x.resonatorId) } : x)
    .sort((a, b) => resName(a.resonatorId).localeCompare(resName(b.resonatorId)))
}

// the card at its natural size (62 x 45 rem), zoomed to fit under the head with the rail beside it
function useFit(): number {
  const fit = () => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    return Math.min(1, (window.innerHeight - 64 - 70) / (45 * rem), (window.innerWidth - 140) / (62 * rem + 78))
  }
  const [zoom, setZoom] = useState(fit)
  useEffect(() => {
    const on = () => setZoom(fit())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return zoom
}

export function LookEditor({ initial }: { initial: string | null }) {
  const { mine, me } = useScope()
  const rows = useMemo(() => mine ? mine.builds.map((b) => fromPlayer(mine, b)) : [], [mine])
  const list = useMemo(() => resonatorsOf(rows), [rows])
  const [pick, setPick] = useState<string | null>(initial)
  const row = list.find((x) => x.resonatorId === pick) ?? list[0] ?? null
  const resId = row?.resonatorId ?? null

  const detailRead = useQuery({ ...lbq.build(row?.buildId ?? ''), enabled: Boolean(row) })
  const d = detailRead.data?.buildId === row?.buildId ? detailRead.data ?? null : null
  const card = useComputed(d ? `${d.buildId}:look` : null, () => loadCard(d!, d!.best))

  // the stored look, a save made here (the build's detail leaves out images in review), and unsaved edits
  const [saved, setSaved] = useState<Record<string, CardDoc | null>>({})
  const [drafts, setDrafts] = useState<Record<string, CardDoc>>({})
  const stored = resId && resId in saved ? saved[resId] : d?.card ?? null
  const draft = (resId ? drafts[resId] : undefined) ?? stored ?? DEFAULT_LOOK
  const changes = resId && drafts[resId] ? changesOf(drafts[resId], stored ?? DEFAULT_LOOK) : 0
  const dirty = Boolean(resId && drafts[resId])
  const anyDirty = Object.keys(drafts).length > 0
  const style = lookStyle(draft)
  const hidden = lookHidden(draft)
  const edit = (next: CardDoc) => { if (resId) setDrafts((all) => ({ ...all, [resId]: next })) }
  const patchStyle = (patch: Partial<ShowcaseCardStyle>) => edit(docOf({ ...style, ...patch }, hidden))
  const patchHidden = (patch: Partial<ShowcaseCardHidden>) => edit(docOf(style, { ...hidden, ...patch }))
  const revert = () => { if (resId) setDrafts((all) => { const rest = { ...all }; delete rest[resId]; return rest }) }

  const [pane, setPane] = useState<Pane | null>(null)
  const [editMode, setEditMode] = useState<'portrait' | 'backdrop' | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [surface, setSurface] = useState(DEFAULT_PORTRAIT_SURFACE)
  const shownSurface = style.surface ?? surface
  const zoom = useFit()
  const confirmation = useConfirm()
  const spineArt = useSpineArt(resId, card.value?.rail.portraitSrc ?? '')

  const presetsRead = useQuery(lbq.presets())
  const presets = presetsRead.data?.presets ?? null
  const mediaRead = useQuery(lbq.media())
  const uploads = mediaRead.data?.media.filter((m) => m.purpose === 'card') ?? null
  const [presetName, setPresetName] = useState('')

  // the calculator's saved cards, this resonator's first
  const appCardsById = useAppStore((s) => s.ui.preferences.showcaseCards) as Record<string, AppCard>
  const appCards = useMemo(() => {
    const own = resId ? canonicalResonatorId(resId) : null
    return Object.entries(appCardsById).filter(([, card]) => card?.style)
      .sort(([a], [b]) => Number(canonicalResonatorId(b) === own) - Number(canonicalResonatorId(a) === own) || resName(a).localeCompare(resName(b)))
  }, [appCardsById, resId])

  // closing with unsaved edits requires a second press, on a button that briefly reads Discard?
  const [asking, setAsking] = useState(false)
  const askTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(askTimer.current), [])
  const close = () => {
    if (anyDirty && !asking) {
      setAsking(true)
      window.clearTimeout(askTimer.current)
      askTimer.current = window.setTimeout(() => setAsking(false), 2600)
      return
    }
    closeLooks()
  }

  const open = (next: Pane | null) => {
    const target = next === pane ? null : next
    if (editMode && target !== editMode) setEditMode(null)
    setPane(target)
  }
  const choose = (id: string) => { setPick(id); setPane(null); setEditMode(null) }

  // esc closes the open pane first, then the editor; bound each render so it reads the current pane and edits
  useEffect(() => {
    const on = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.cfm__seal')) return
      event.preventDefault()
      if (pane) open(null)
      else close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  })

  // lock the scroll of the page under the editor
  useEffect(() => {
    const root = document.documentElement
    const was = root.style.overflow
    root.style.overflow = 'hidden'
    return () => { root.style.overflow = was }
  }, [])

  const save = () => {
    if (!resId || !d) return
    setBusy('save')
    const doc = docOf(style, hidden)
    lbApi.putCard(resId, doc).then(() => {
      setSaved((all) => ({ ...all, [resId]: doc }))
      revert()
      // refetch the lists and builds that show the viewer's look
      void invalidateLb()
      notify(messages.lookSaved)
    }, failed).finally(() => setBusy(null))
  }

  // one hidden file input for both images, with state because the panel receives the pick
  const [picker, setPicker] = useState<HTMLInputElement | null>(null)
  const [picking, setPicking] = useState<'portrait' | 'backdrop'>('portrait')
  const wear = (target: 'portrait' | 'backdrop', id: string) =>
    patchStyle(target === 'portrait' ? { portraitImage: `media:${id}` } : { backdropImage: `media:${id}` })
  // prepare and upload a picked file, or the image at a link
  const upload = (target: 'portrait' | 'backdrop', file: Promise<File>) => {
    setBusy(target)
    file.then((picked) => prepareImage(picked, 'card')).then((image) => lbApi.upload('card', image)).then((m) => {
      queryClient.setQueryData(lbKeys.media(), (r: { media: MediaItem[] } | undefined) => r ? { media: [m, ...r.media] } : r)
      wear(target, m.id)
      notify(messages.uploaded)
    }, (e: unknown) => notify(e instanceof PrepareError ? e.message : errorText(e), true)).finally(() => setBusy(null))
  }
  // apply a calculator card's look as this resonator's draft, uploading its images once per editor visit
  const carried = useRef(new Map<string, string>())
  const carry = async (ref: string | null): Promise<string | null> => {
    if (!ref) return null
    const known = carried.current.get(ref)
    if (known) return `media:${known}`
    const file = await appImageFile(ref)
    if (!file) return null
    const m = await lbApi.upload('card', await prepareImage(file, 'card'))
    queryClient.setQueryData(lbKeys.media(), (r: { media: MediaItem[] } | undefined) => r ? { media: [m, ...r.media] } : r)
    carried.current.set(ref, m.id)
    return `media:${m.id}`
  }
  const applyAppCard = (id: string, from: AppCard) => {
    const target = resId
    if (!target) return
    setBusy(`app:${id}`)
    const fresh = [from.style.portraitImage, from.style.backdropImage].some((ref) => ref && !carried.current.has(ref))
    Promise.allSettled([carry(from.style.portraitImage), carry(from.style.backdropImage)]).then(([portrait, backdrop]) => {
      const image = (result: PromiseSettledResult<string | null>) => result.status === 'fulfilled' ? result.value : null
      const look = { style: { ...from.style, portraitImage: image(portrait), backdropImage: image(backdrop) }, hidden: from.hidden } as CardDoc
      setDrafts((all) => ({ ...all, [target]: docOf(lookStyle(look), lookHidden(look)) }))
      const failed = [portrait, backdrop].find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed) notify(failed.reason instanceof PrepareError ? failed.reason.message : errorText(failed.reason), true)
      else if (fresh && (image(portrait) || image(backdrop))) notify(messages.uploaded)
    }).finally(() => setBusy(null))
  }

  const dropUpload = (m: MediaItem) => confirmation.confirm({
    title: 'Delete this upload?',
    message: 'are you sure about that?',
    confirmLabel: 'Delete upload',
    variant: 'danger',
    onConfirm: () => {
      lbApi.deleteMedia(m.id).then(() => {
        queryClient.setQueryData(lbKeys.media(), (r: { media: MediaItem[] } | undefined) => r ? { media: r.media.filter((x) => x.id !== m.id) } : r)
        notify(messages.uploadDeleted)
      }, failed)
    },
  })

  const savePreset = () => {
    const name = presetName.trim()
    if (!name) return
    setBusy('preset')
    lbApi.createPreset({ name, style: docOf(style, hidden).style }).then(() => {
      setPresetName('')
      void queryClient.invalidateQueries({ queryKey: lbKeys.presets() })
      notify(messages.presetSaved(name))
    }, failed).finally(() => setBusy(null))
  }
  const dropPreset = (id: string) => {
    lbApi.deletePreset(id).then(() => void queryClient.invalidateQueries({ queryKey: lbKeys.presets() }), failed)
  }

  const resetGroup = (group: 'portrait' | 'backdrop') => group === 'portrait'
    ? edit(docOf({ ...style, portraitImage: null, portraitCredit: null, portraitX: null, portraitY: null, portraitScale: null, maskTop: null, maskRight: null,
      maskBottom: null, maskLeft: null, maskTopSharp: null, maskRightSharp: null, maskBottomSharp: null, maskLeftSharp: null }, { ...hidden, portraitCredit: false }))
    : edit(docOf({ ...style, backdropImage: null, backdropCredit: null, backdropX: null, backdropY: null, backdropScale: null, backdropBlur: null, backdropOpacity: null },
      { ...hidden, backdropCredit: false }))
  const resetSection = (section: 'show' | 'color' | 'type') => section === 'show'
    ? edit(docOf({ ...style, statsColumn: null, portraitCredit: null, backdropCredit: null }, { ...DEF_SHOWCASE_HIDE }))
    : patchStyle(section === 'color' ? { accent: null, surface: null, opacity: null } : { displayFont: null, monoFont: null, text: null })
  const noop = () => undefined

  // the chip row scrolls sideways with the wheel, fades its hidden ends, and scrolls to the current chip
  const chips = useRef<HTMLElement>(null)
  const [more, setMore] = useState('')
  useEffect(() => {
    const el = chips.current
    if (!el) return undefined
    const look = () => setMore([el.scrollLeft > 2 ? 'l' : '', el.scrollLeft + el.clientWidth < el.scrollWidth - 2 ? 'r' : ''].filter(Boolean).join(' '))
    const wheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || el.scrollWidth <= el.clientWidth) return
      event.preventDefault()
      el.scrollLeft += event.deltaY
    }
    const watch = new ResizeObserver(look)
    watch.observe(el)
    el.addEventListener('scroll', look, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    look()
    return () => { watch.disconnect(); el.removeEventListener('scroll', look); el.removeEventListener('wheel', wheel) }
  }, [list.length])
  useEffect(() => {
    chips.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [resId])

  // the pane is in the stage, outside the card, so the card's zoom and rounded clip do not affect it
  const stage = useRef<HTMLDivElement>(null)
  const cardBox = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const paneBox = useRef<HTMLDivElement>(null)
  const [paneAt, setPaneAt] = useState<{ left: number; top: number; max: number } | null>(null)
  const shownPane = Boolean(pane && d && card.value)
  useLayoutEffect(() => {
    if (!shownPane) return
    const place = () => {
      const key = rail.current?.querySelector<HTMLElement>(`[data-key="${pane}"]`)
      const host = cardBox.current, room = stage.current, box = paneBox.current
      if (!key || !host || !room || !box) return
      const s = room.getBoundingClientRect(), c = host.getBoundingClientRect()
      const max = Math.floor(c.height - PANE_GAP * 2)
      const tall = Math.min(box.offsetHeight, max)
      const want = key.getBoundingClientRect().top - s.top - 8
      const top = Math.max(c.top - s.top + PANE_GAP, Math.min(c.bottom - s.top - tall - PANE_GAP, want))
      const next = { left: Math.round(c.right - s.left - box.offsetWidth - PANE_GAP), top: Math.round(top), max }
      setPaneAt((now) => now && now.left === next.left && now.top === next.top && now.max === next.max ? now : next)
    }
    place()
    const watch = new ResizeObserver(place)
    if (paneBox.current) watch.observe(paneBox.current)
    if (cardBox.current) watch.observe(cardBox.current)
    // the card is centred, so a resize can move it without changing its size
    window.addEventListener('resize', place)
    return () => { watch.disconnect(); window.removeEventListener('resize', place) }
  }, [pane, zoom, shownPane])

  const panel: CustomizePanelProps | null = card.value ? {
    layout: 'seal', onLayoutChange: noop,
    accent: style.accent ?? card.value.rail.accent, surface: shownSurface, text: style.text ?? inkForSurface(shownSurface),
    cardOpacity: style.opacity ?? 82,
    portraitX: style.portraitX ?? 50, portraitY: style.portraitY ?? 50, portraitScale: style.portraitScale ?? 50,
    maskTop: style.maskTop ?? 0, maskRight: style.maskRight ?? 0, maskBottom: style.maskBottom ?? 45, maskLeft: style.maskLeft ?? 0,
    maskTopSharp: style.maskTopSharp ?? 0, maskRightSharp: style.maskRightSharp ?? 0, maskBottomSharp: style.maskBottomSharp ?? 0, maskLeftSharp: style.maskLeftSharp ?? 0,
    portraitImage: lookImage(style.portraitImage), backdropImage: lookImage(style.backdropImage), resId, fallbackArt: card.value.rail.portraitSrc,
    displayFont: style.displayFont ?? null,
    backdropX: style.backdropX ?? (style.backdropY == null ? 20 : 50), backdropY: style.backdropY ?? (style.backdropX == null ? 50 : 28),
    backdropScale: style.backdropScale ?? 67, backdropBlur: style.backdropBlur ?? 30, backdropOpacity: style.backdropOpacity ?? 67,
    statsColumn: style.statsColumn ?? 'build', portraitCredit: style.portraitCredit ?? '', backdropCredit: style.backdropCredit ?? '',
    textSlots: style.textSlots ?? {}, customCss: '',
    editMode, onEdit: (group) => setEditMode((now) => now === group ? null : group),
    hidden, onToggleHidden: (key) => patchHidden({ [key]: !hidden[key] }),
    onStyleChange: patchStyle, onResetSection: resetSection, onResetGroup: resetGroup,
    onPickImage: (target) => { setPicking(target); picker?.click() },
    onLinkImage: (target, url) => upload(target, lbApi.linkedImage(url)),
    onReset: () => edit(DEFAULT_LOOK),
    onCapture: noop, captureAction: null, capturing: false, onExport: noop, onImportFile: noop,
    docked: false, drawerOpen: false, onToggleDrawer: noop, onExpandCss: noop,
    // the leaderboard's look options, without layout, import, export, css and identity
    board: true,
  } : null

  const paneHead = (label: string) => (
    <div className="ctz-ins-head">
      <b>{label}</b>
      <button type="button" className="ctz-chip" aria-label="Close" onClick={() => open(null)}><X size="0.75rem" aria-hidden="true" /></button>
    </div>
  )

  const paneBody = pane === 'presets' ? <>
    {paneHead('Presets')}
    <div className="ctz-ins-scroll"><div className="lkp-grp">
      {presets?.length ? presets.map((p) => (
        <div key={p.id} className="lkp-pre">
          <i style={{ '--a': p.style.accent ?? 'var(--res)', '--s': p.style.surface ?? 'var(--head)' } as CSSProperties} aria-hidden="true" />
          <span><b>{p.name}</b><small>{p.shared ? 'shared' : dayText(p.updatedAt)}</small></span>
          <button type="button" className="act" onClick={() => edit(docOf(lookStyle({ style: p.style, hidden } as CardDoc), hidden))}>Apply</button>
          {p.own ? <button type="button" className="k-tool ibs" aria-label={`Delete ${p.name}`} data-l="Delete" onClick={() => dropPreset(p.id)}><X className="lu" aria-hidden="true" /></button> : null}
        </div>
      )) : <p className="lkp-q">{presetsRead.isError ? errorText(presetsRead.error) : presets ? 'no presets yet' : 'loading...'}</p>}
      <form className="lkp-new" onSubmit={(event) => { event.preventDefault(); savePreset() }}>
        <input value={presetName} maxLength={32} onChange={(event) => setPresetName(event.target.value)} placeholder="name this look" aria-label="Preset name" />
        <button type="submit" className="act" disabled={!presetName.trim() || busy != null}>Save preset</button>
      </form>
      {appCards.length ? <>
        <span className="ctz-sub">From the calculator</span>
        {appCards.map(([id, from]) => {
          const images = appImageCount(from)
          return (
            <div key={id} className="lkp-pre">
              <i style={{ '--a': from.style.accent ?? 'var(--res)', '--s': from.style.surface ?? 'var(--head)' } as CSSProperties} aria-hidden="true" />
              <span><b>{resName(id)}</b><small>{images ? `${images} ${images === 1 ? 'image' : 'images'}` : 'style only'}</small></span>
              <button type="button" className="act" disabled={busy != null} onClick={() => applyAppCard(id, from)}>{busy === `app:${id}` ? 'Copying' : 'Apply'}</button>
            </div>
          )
        })}
      </> : null}
    </div></div>
  </> : pane === 'uploads' ? <>
    {paneHead('Uploads')}
    <div className="ctz-ins-scroll"><div className="lkp-grp">
      {uploads?.length ? <div className="lkp-ups">{uploads.map((m) => (
        <div key={m.id} className="lkp-up">
          <img src={lbApi.mediaUrl(m.id)} alt="" loading="lazy" />
          <span className={`lkp-st ${m.status}`}>{STATUS[m.status]}</span>
          <span className="lkp-up-acts">
            {m.status !== 'rejected' ? <>
              <button type="button" className="lk" onClick={() => wear('portrait', m.id)}>Portrait</button>
              <button type="button" className="lk" onClick={() => wear('backdrop', m.id)}>Backdrop</button>
            </> : null}
            <button type="button" className="k-tool ibs" aria-label="Delete upload" data-l="Delete" onClick={() => dropUpload(m)}><X className="lu" aria-hidden="true" /></button>
          </span>
        </div>
      ))}</div> : <p className="lkp-q">{mediaRead.isError ? errorText(mediaRead.error) : uploads ? 'nothing uploaded yet' : 'loading...'}</p>}
    </div></div>
  </> : pane && panel ? <CustomizeInspector panel={panel} shown={pane} spineArt={spineArt} onClose={() => open(null)} /> : null

  const paneButton = ([key, label, Glyph]: [Pane, string, ComponentType<{ className?: string }>]) => (
    <button key={key} type="button" className="lkw-well" data-key={key} aria-pressed={pane === key} disabled={!panel} onClick={() => open(key)}>
      <Glyph className="lkw-i" /><em>{label}</em>
    </button>
  )

  return createPortal(
    <div className="lbs lkr" role="dialog" aria-modal="true" aria-label="Card looks">
      <div className="lkr-veil" />
      <header className="lkr-head">
        <b>Card looks</b>
        <nav ref={chips} className="lkr-res" data-more={more || undefined} aria-label="Resonators">
          {list.map((x) => (
            <button key={x.resonatorId} type="button" className="lkr-chip" aria-current={x.resonatorId === resId ? 'true' : undefined} onClick={() => choose(x.resonatorId)}>
              <img src={resFace(x.formId)} alt="" />
              <span><b>{resName(x.resonatorId)}</b><small>{x.score != null ? pct1(x.score) : 'unranked'}</small></span>
              {drafts[x.resonatorId] ? <em aria-label="unsaved" /> : null}
            </button>
          ))}
        </nav>
        <span className="sp" />
        {resId ? <span className={`lkr-state${dirty ? ' dirty' : ''}`}><i />{dirty ? `${changes} ${changes === 1 ? 'change' : 'changes'}` : `${resName(resId)} look`}</span> : null}
        <button type="button" className="act" disabled={!dirty || busy != null} onClick={revert}>Revert</button>
        <button type="button" className="act go" disabled={!dirty || busy != null} onClick={save}>{busy === 'save' ? 'Saving' : 'Save look'}</button>
        <button type="button" className={`lkr-x${asking ? ' ask' : ''}`} aria-label={asking ? 'Discard changes and close' : 'Close'} onClick={close}>
          {asking ? 'Discard?' : <X className="lu" aria-hidden="true" />}
        </button>
      </header>

      <div ref={stage} className="lkr-stage">
        {!list.length ? <div className="empty">{mine || !me?.uids.length ? 'no builds on the boards yet' : 'loading...'}</div> : <>
          <div ref={cardBox} className="fcard lkr-card" style={{ zoom } as CSSProperties} key={resId ?? ''}>
            {detailRead.error && !d ? <span className="fcard-err">{errorText(detailRead.error)}</span>
              : !d || !card.value ? card.error ? <span className="fcard-err">{card.error}</span> : <AppLdrVrly mode="inline" text="drawing the card..." />
              : <>
                <LbCard build={card.value} score={d.best?.score ?? null} damage={d.best?.dpr ?? null} holder={{ name: d.name, uid: d.uid }} look={draft} onSurface={setSurface} />
                <div className="lk-zones">
                  {ZONES.map(([key, x, y, w, h]) => (
                    <button key={key} type="button" className={`lk-zn${pane === key ? ' on' : ''}`} data-k={key} aria-label={`Edit ${key}`}
                      style={{ left: `${x / 9.92}%`, top: `${y / 7.2}%`, width: `${w / 9.92}%`, height: `${h / 7.2}%` }} onClick={() => open(key)}>
                      <span>{LAYERS.find((l) => l[0] === key)?.[1]}</span>
                    </button>
                  ))}
                </div>
              </>}
          </div>
          {paneBody && shownPane ? (
            <div ref={paneBox} className="wk-tune ctz lkp" data-pane={pane ?? undefined}
              style={paneAt ? { left: paneAt.left, top: paneAt.top, '--lkp-max': `${paneAt.max}px` } as CSSProperties : { visibility: 'hidden' }}>
              <div className="ctz-ins">{paneBody}</div>
            </div>
          ) : null}
          <div ref={rail} className="lkw" role="toolbar" aria-label="Card look" aria-orientation="vertical" style={{ zoom: Math.max(zoom, 0.85) } as CSSProperties}>
            {LAYERS.map(paneButton)}
            <hr />
            {MORE.map(paneButton)}
          </div>
        </>}
      </div>
      {resId ? <p className="lkr-foot">{dirty ? 'unsaved changes' : <>on every <b>{resName(resId)}</b> build</>}</p> : null}

      <input ref={setPicker} type="file" accept="image/*" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) upload(picking, Promise.resolve(file)); event.target.value = '' }} />
      <ConfirmHost control={confirmation} portalTarget={document.body} />
    </div>,
    document.body,
  )
}
