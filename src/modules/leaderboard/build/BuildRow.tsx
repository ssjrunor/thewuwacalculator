/*
  Author: Runor Ewhro
  description: a build row for boards and other build lists; an open row shows the build detail.
*/

import { lazy, memo, Suspense, useCallback, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import { getBuildEvaluationTone } from '@/domain/evaluation/buildPresentation'
import { formatTruncCompact } from '@/shared/lib/number'
import AppLdrVrly from '@/shared/ui/AppLoaderOverlay'
import { resName, resThumb, scaleStat } from '../core/game'
import { unrankedWord, type Row } from '../core/rows'
import { useScope } from '../core/scope'
import { grp, playerName } from '../core/text'
import { bindPanelRow, sdCell } from '../core/ui/hoverMarks'
import { Grade, Region, Seq, Standing } from '../core/ui/marks'
import { BoardRef, PlayerRef } from '../core/ui/Ref'
import { useLbMenu } from '../menus/menus'
import { AngelLight, AngelMark, angelVars, ButtonFace } from '../people/Angel'
import { tiltRef } from '../people/angelTilt'
import { lookOf } from '../people/look'
import { LookAvatar, NamecardBack } from '../people/PlayerFace'
import { ownsPlayer } from '../viewer/session'
import { CardWeapon, Kit, rowColumns, Sets, StatCells, type RowOpts } from './cells'

// an opened build imports the engine, so it loads when a row first opens (or after the list renders, preloadDetail),
// separate from the list chunk
const loadDetailCode = () => import('./BuildDetail')
const BuildDetail = lazy(() => loadDetailCode().then((module) => ({ default: module.BuildDetail })))
// fetch the opened-build code while the page is idle, so the first row opens at once
export function preloadDetail(): void {
  const start = () => { void loadDetailCode() }
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 3_000 })
  else setTimeout(start, 1_500)
}

const LEAD_TAG = { top: '#1', up: 'Upload' }
const NO_OPTS: RowOpts = {}

// memoized by its own props, so scrolling, page loads and other rows opening skip rendered rows
export const BuildRow = memo(function BuildRow({ x, o = NO_OPTS, i = 0, open, onToggle, mine, p, cls, children }: {
  x: Row
  o?: RowOpts
  i?: number
  open: boolean
  // opens or closes the row; one shared callback, called with the row's build
  onToggle: (buildId: string) => void
  // whether the viewer owns the build (a hidden uid only hides it from the row)
  mine?: boolean
  // the row's bar length, 0 to 100; the build's standing by default
  p?: number
  cls?: string
  // content under the BuildDetail body, such as the owner's card list
  children?: ReactNode
}) {
  const { me, mine: own } = useScope()
  const you = mine ?? ownsPlayer(me, x)
  const why = unrankedWord(x)
  // an unranked build has an empty bar
  const bar = p ?? (x.rank == null ? 0 : x.total ? (1 - (x.rank - 1) / x.total) * 100 : 100)
  const key = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onToggle(x.buildId) }
  }
  const tone = x.score != null ? getBuildEvaluationTone(x.score) : null
  // a customized player's look on rows outside their profile (null when plain); the viewer's own rows read their
  // profile privately, with pending images
  const listed = x.look !== undefined
  // the viewer's own profile, read once for the page (ScopeCtx mine)
  const ownRead = listed && you ? own : null
  const look = ownRead?.profile ? lookOf(ownRead.profile, Boolean(ownRead.angel)) : x.look ?? null
  // a tuned row and its opened build use the player's accent
  const tint: Record<string, string> = look?.accent ? { '--res': look.accent, '--accent': look.accent } : {}
  const ink: Record<string, string | number> = tone ? { '--gc': tone.color, '--tb': tone.bg, '--tt': tone.text } : {}
  // bind the row's element to its data for the stat panel
  const bind = useCallback((el: HTMLDivElement | null) => bindPanelRow(el, x), [x])
  const menu = useLbMenu()
  return (
    <>
      <ContextTrigger asChild ownsLinks ariaLabel="Build actions" location="lb.build" context={x}
        getItems={() => menu.build(x, { open, mine: you, self: o.self, res: o.res, opensBoard: o.opens === 'board' }, onToggle)}>
      <div role="button" tabIndex={0} aria-expanded={open} data-row={x.buildId} ref={bind}
        className={`row brow${open ? ' open' : ''}${you ? ' me' : ''}${why ? ' unr' : ''}${x.hidden ? ' hid' : ''}${look?.accent ? ' tint' : ''}${cls ? ` ${cls}` : ''}`}
        style={{ gridTemplateColumns: rowColumns(o), '--p': `${bar.toFixed(1)}%`, ...ink, ...tint, '--i': Math.min(i, 24) } as CSSProperties}
        onClick={() => onToggle(x.buildId)} onKeyDown={key}>
        {o.lead ? <span className={`br-ev k-${o.lead.kind}`}><b>{o.lead.text}</b><i>{LEAD_TAG[o.lead.kind]}</i></span> : null}
        <Standing x={x} of={o.res} />
        {o.res ? <span className="nm br-res"><img src={resThumb(x.formId)} alt="" decoding="async" /><BoardRef id={x.resonatorId}>{resName(x.resonatorId)}</BoardRef>
          {o.self && x.hidden ? <span className="k-you k-hid" title="only you can see this build">hidden</span> : null}</span> : null}
        {o.self ? null : <>
        <span className={`nm${look?.angel ? ' k-nc ang agb' : look ? ' k-av' : ''}`} ref={look?.angel ? tiltRef : undefined}
          style={{ ...(look?.accent ? { '--me': look.accent } : {}), ...(look?.angel ? angelVars(look.accent, look.accent2) : {}) } as CSSProperties}>
          {look?.angel ? <NamecardBack look={look} /> : null}
          {look ? <LookAvatar look={look} name={x.name} className="k-nc-av" /> : null}
          <Region region={x.region} /><PlayerRef who={x}>{look?.angel ? <span className="agn">{playerName(x)}</span> : playerName(x)}</PlayerRef>{look?.angel ? <AngelMark /> : null}{you ? <span className="k-you">you</span> : null}
          {x.hidden ? <span className="k-you k-hid" title="only you can see this build">hidden</span> : null}
          {look?.angel ? <><ButtonFace /><AngelLight /></> : null}</span>
        </>}
        <Seq n={x.sequence} cls="k-n" />
        {x.scenario ? <Kit x={{ resonatorId: x.resonatorId, scenario: x.scenario, buildId: x.buildId }} /> : <CardWeapon weaponId={x.weaponId} />}
        <Sets x={x} />
        <StatCells s={x.stats} stat={scaleStat(x.resonatorId)} tag={o.res} hover={x} />
        {o.extra ?? null}
        <span className="k-b r" {...(x.dpr != null ? sdCell(x, 'dpr') : {})}>{x.dpr != null ? grp(x.dpr) : '-'}</span>
        <span className="bsc">{x.score != null
          ? <><Grade score={x.score} /><b className="bs-n">{formatTruncCompact(x.score, 1)}</b><i className="bs-u">%</i><span className="bs-w" /></>
          : <b className="bs-n">-</b>}</span>
      </div>
      </ContextTrigger>
      {open ? <div className={`k-ex${look?.accent ? ' tint' : ''}`} style={tint as CSSProperties}>
        <Suspense fallback={<AppLdrVrly mode="inline" text="opening the build..." />}><BuildDetail x={x} mine={you}>{children}</BuildDetail></Suspense>
      </div> : null}
    </>
  )
})
