/*
  Author: Runor Ewhro
  description: the card look editor: the viewer's resonators, the card with its layers, and the layers, presets and
               uploads beside it. a look applies to every build of that resonator.
*/

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Bookmark, Eye, Image as ImageIcon, PanelTop, Type, Upload, UserRound, X } from 'lucide-react'
import type { MediaItem } from '@/domain/leaderboard/api'
import type { CardDoc } from '@/domain/leaderboard/documents'
import { DEF_SHOWCASE_CARD_STYLE, DEF_SHOWCASE_HIDE, type ShowcaseCardHidden, type ShowcaseCardStyle } from '@/domain/entities/preferences'
import { CustomizeInspector, useSpineArt, type CustomizePane, type CustomizePanelProps } from '@/modules/simulation/surfaces/showcase/Customize'
import { DEFAULT_PORTRAIT_SURFACE, inkForSurface } from '@/modules/simulation/surfaces/showcase/portraitSurface'
import AppLdrVrly from '@/shared/ui/AppLoaderOverlay'
import { queryClient } from '@/shared/lib/queryClient'
import { ConfirmHost } from '@/shared/ui/ConfirmationModal'
import { useConfirm } from '@/shared/hooks/useConfirmation'
import { sharedResonatorId } from '@/domain/leaderboard/identity'
import { lbApi } from '../../api/client'
import { lbKeys, lbq } from '../../api/queries'
import { errorText } from '../../model/cardTrack'
import { dayText, resFace, resName, score1 } from '../../model/format'
import { fromPlayer, type Row } from '../../model/listed'
import { PrepareError, prepareImage } from '../../lib/prepareImage'
import { useScope } from '../../state/ctx'
import { closeLooks } from '../../state/looks'
import { loadCard, useAsync } from '../build/BuildDetail'
import { LbCard, lookHidden, lookImage, lookStyle } from '../build/LbCard'
import { said } from '../../chrome/toasts'

const DEFAULT_LOOK = { style: { ...DEF_SHOWCASE_CARD_STYLE }, hidden: { ...DEF_SHOWCASE_HIDE } } as CardDoc
const STATUS: Record<MediaItem['status'], string> = { pending: 'In review', approved: 'Approved', rejected: 'Rejected' }

type Layer = Exclude<CustomizePane, 'css'>
type Pane = Layer | 'presets' | 'uploads'
const LAYERS: Array<[Layer, string, ComponentType<{ className?: string }>]> = [
  ['type', 'Type', Type], ['marks', 'Marks', Eye], ['glass', 'Glass', PanelTop], ['portrait', 'Portrait', UserRound], ['backdrop', 'Backdrop', ImageIcon],
]
const MORE: Array<[Pane, string, ComponentType<{ className?: string }>]> = [['presets', 'Presets', Bookmark], ['uploads', 'Uploads', Upload]]
// the card's parts, measured on the card at 992 x 720 and placed as shares of it (the card is sized in rem, so it
// shrinks with the app's type): the backdrop is the whole card, under the rest
const ZONES: Array<[Layer, number, number, number, number]> = [
  ['backdrop', 0, 0, 992, 720], ['portrait', 6, 6, 330, 356], ['type', 20, 362, 318, 78], ['glass', 362, 44, 612, 390], ['marks', 10, 438, 972, 276],
]
const PANE_GAP = 12
const PANE_MAX = 432

// a stored look, as the leaderboard stores it: no custom css
const docOf = (style: ShowcaseCardStyle, hidden: ShowcaseCardHidden): CardDoc => ({ style: { ...style, customCss: null }, hidden } as CardDoc)

// fields that differ between two looks; unset and null are the same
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

// each resonator once, by its best build: ranked by score, then the newest. the look covers every build of it, so a
// rover kept in both forms shows as both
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
  const { toast, mine, me } = useScope()
  const rows = useMemo(() => mine ? mine.builds.map((b) => fromPlayer(mine, b)) : [], [mine])
  const list = useMemo(() => resonatorsOf(rows), [rows])
  const [pick, setPick] = useState<string | null>(initial)
  const row = list.find((x) => x.resonatorId === pick) ?? list[0] ?? null
  const resId = row?.resonatorId ?? null

  const detailRead = useQuery({ ...lbq.build(row?.buildId ?? ''), enabled: Boolean(row) })
  const d = detailRead.data?.buildId === row?.buildId ? detailRead.data ?? null : null
  const card = useAsync(d ? `${d.buildId}:look` : null, () => loadCard(d!, d!.best))

  // the look as stored, a save made here (the build's detail leaves out images still in review), and edits not saved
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

  // closing with edits not saved asks once: the close mark turns to Discard? for a moment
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

  // esc folds the open pane first, then leaves; bound each render so it reads this render's pane and edits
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

  // the page under the editor stays in place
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
      void queryClient.invalidateQueries({ queryKey: ['lb', 'build'] })
      toast(said.lookSaved)
    }, (e: unknown) => toast(errorText(e), true)).finally(() => setBusy(null))
  }

  // one hidden file input for both images; these are state because the panel receives the pick
  const [picker, setPicker] = useState<HTMLInputElement | null>(null)
  const [picking, setPicking] = useState<'portrait' | 'backdrop'>('portrait')
  const wear = (target: 'portrait' | 'backdrop', id: string) =>
    patchStyle(target === 'portrait' ? { portraitImage: `media:${id}` } : { backdropImage: `media:${id}` })
  const upload = (file: File) => {
    const target = picking
    setBusy(target)
    prepareImage(file, 'card').then((image) => lbApi.upload('card', image)).then((m) => {
      queryClient.setQueryData(lbKeys.media(), (r: { media: MediaItem[] } | undefined) => r ? { media: [m, ...r.media] } : r)
      wear(target, m.id)
      toast(said.uploaded)
    }, (e: unknown) => toast(e instanceof PrepareError ? e.message : errorText(e), true)).finally(() => setBusy(null))
  }
  const dropUpload = (m: MediaItem) => confirmation.confirm({
    title: 'Delete this upload?',
    message: 'are you sure about that?',
    confirmLabel: 'Delete upload',
    variant: 'danger',
    onConfirm: () => {
      lbApi.deleteMedia(m.id).then(() => {
        queryClient.setQueryData(lbKeys.media(), (r: { media: MediaItem[] } | undefined) => r ? { media: r.media.filter((x) => x.id !== m.id) } : r)
        toast(said.uploadDeleted)
      }, (e: unknown) => toast(errorText(e), true))
    },
  })

  const savePreset = () => {
    const name = presetName.trim()
    if (!name) return
    setBusy('preset')
    lbApi.createPreset({ name, style: docOf(style, hidden).style }).then(() => {
      setPresetName('')
      void queryClient.invalidateQueries({ queryKey: lbKeys.presets() })
      toast(said.presetSaved(name))
    }, (e: unknown) => toast(errorText(e), true)).finally(() => setBusy(null))
  }
  const dropPreset = (id: string) => {
    lbApi.deletePreset(id).then(() => void queryClient.invalidateQueries({ queryKey: lbKeys.presets() }), (e: unknown) => toast(errorText(e), true))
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

  // the chip row scrolls sideways: the wheel moves it, its hidden ends fade, and the current chip stays in view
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

  // the pane opens on the card at the height of the rail key that names it
  const cardBox = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const paneBox = useRef<HTMLDivElement>(null)
  const [paneTop, setPaneTop] = useState(PANE_GAP)
  useLayoutEffect(() => {
    const key = pane ? rail.current?.querySelector<HTMLElement>(`[data-key="${pane}"]`) : null
    const host = cardBox.current
    if (!key || !host) return
    const tall = Math.min(paneBox.current?.offsetHeight ?? PANE_MAX, PANE_MAX)
    const y = (key.getBoundingClientRect().top - host.getBoundingClientRect().top) / zoom - 8
    setPaneTop(Math.max(PANE_GAP, Math.min(host.offsetHeight - tall - PANE_GAP, y)))
  }, [pane, zoom])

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
    onReset: () => edit(DEFAULT_LOOK),
    onCapture: noop, captureAction: null, capturing: false, onExport: noop, onImportFile: noop,
    docked: false, drawerOpen: false, onToggleDrawer: noop, onExpandCss: noop,
    // the leaderboard's look: no layout, import, export, css or identity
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

  const well = ([key, label, Glyph]: [Pane, string, ComponentType<{ className?: string }>]) => (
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
              <span><b>{resName(x.resonatorId)}</b><small>{x.score != null ? score1(x.score) : 'unranked'}</small></span>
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

      <div className="lkr-stage">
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
                {paneBody ? <div ref={paneBox} className="wk-tune ctz lkp" data-pane={pane ?? undefined} style={{ top: paneTop }}>
                  <div className="ctz-ins">{paneBody}</div>
                </div> : null}
              </>}
          </div>
          <div ref={rail} className="lkw" role="toolbar" aria-label="Card look" aria-orientation="vertical" style={{ zoom: Math.max(zoom, 0.85) } as CSSProperties}>
            {LAYERS.map(well)}
            <hr />
            {MORE.map(well)}
          </div>
        </>}
      </div>
      {resId ? <p className="lkr-foot">{dirty ? 'unsaved changes' : <>on every <b>{resName(resId)}</b> build</>}</p> : null}

      <input ref={setPicker} type="file" accept="image/*" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) upload(file); event.target.value = '' }} />
      <ConfirmHost control={confirmation} portalTarget={document.body} />
    </div>,
    document.body,
  )
}
