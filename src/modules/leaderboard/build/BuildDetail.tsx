/*
  Author: Runor Ewhro
  description: displays a build's score, team, equipment and damage for each scenario.
*/

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowUpRight, Scale } from 'lucide-react'
import { useQueries } from '@tanstack/react-query'
import { teamDamageOf, type BuildDetailResponse, type CellDetailResponse, type ScenarioCell } from '@/domain/leaderboard/api'
import AppLdrVrly from '@/shared/ui/AppLoaderOverlay'
import { lbq } from '../core/api/queries'
import type { CardBuild } from './cardBuild'
import { dayText, grp, pct1, shareSpan, playerName } from '../core/text'
import { resFace, resName, scoreInk, wpnOf, resThumb } from '../core/game'
import { can } from '@/domain/app/permissions'
import { openSubmit } from '../viewer/submit'
import { useScope } from '../core/scope'
import { ReadCheck } from './ReadCheck'
import { LbCard } from './LbCard'
import { CardActions } from './CardActions'
import { ContextTrigger } from '@/application/context-menu/ContextTrigger'
import { BuildTools } from './BuildTools'
import { Region, Seq } from '../core/ui/marks'
import { teammates, type Listed } from '../core/rows'
import { PlayerRef } from '../core/ui/Ref'
import { DamageWaterfall } from './DamageWaterfall'
import { formatTruncCompact } from '@/shared/lib/number'
import { loadCard, loadCell, loadDetail, useComputed } from './cardLoad'
import { rotationSource, rotationUrl } from '../core/rotationLink'
import { CompareBuilds } from './CompareBuilds'
import { MatrixMark } from '../core/ui/MatrixMark'

// the row fields an opened build reads: a scored board row, or an upload without a rank
export type Opened = Pick<Listed, 'buildId' | 'resonatorId' | 'formId' | 'uid' | 'slug' | 'name' | 'anonymous' | 'region' | 'at' | 'total'> & {
  // initial team and weapon from the selected row, or null for an unscored build
  scenario: Listed['scenario'] | null
  rank: number | null
  wouldRank?: number
  dpr: number | null
  // owner visibility setting
  hidden?: boolean
  // restrict unverified images to the owner and staff
  verified?: boolean
}

const scored = (cell: ScenarioCell) => cell.status === 'ok' && cell.score != null
const ROLE: Record<string, string> = { signature: 'Signature', standard: 'Standard', alternative: 'Alternative' }

interface Team { key: string; rank: number; mates: string[]; cells: ScenarioCell[]; top: ScenarioCell | null }

// a team's scored pairing with a weapon
const withWeapon = (team: Team, weaponId: string | null | undefined) =>
  team.cells.find((cell) => cell.scenario.weaponId === weaponId && scored(cell)) ?? null

// sort teams by the initial weapon's scores and retain that order when the selected weapon changes
function teamsOf(d: BuildDetailResponse, weaponId: string | null | undefined): Team[] {
  const byKey = new Map<string, Team>()
  for (const cell of d.cells) {
    const team = byKey.get(cell.scenario.teamKey) ?? { key: cell.scenario.teamKey, rank: cell.scenario.teamRank,
      mates: teammates({ resonatorId: cell.scenario.resonatorId, scenario: cell.scenario }), cells: [], top: null }
    team.cells.push(cell)
    if (scored(cell) && (!team.top || cell.score! > team.top.score!)) team.top = cell
    byKey.set(team.key, team)
  }
  const score = (team: Team) => (withWeapon(team, weaponId) ?? team.top)?.score ?? -1
  return [...byKey.values()].sort((a, b) => score(b) - score(a) || a.rank - b.rank)
}

// the reason shown for a team or weapon without a score
function unscoredText(d: BuildDetailResponse, cells: ScenarioCell[]): string {
  if (cells.some((cell) => cell.reason === 'not_scored_yet')) return d.scoringStatus === 'scoring' ? 'Scoring' : 'not scored yet'
  if (cells.every((cell) => cell.status === 'error')) return "couldn't score this one"
  return 'not supported yet'
}

const DIGITS = [...'0123456789'].map((digit) => <i key={digit}>{digit}</i>)

// restart the digit animation when the score length changes
function Rolling({ text }: { text: string }) {
  let k = text.replace(/\D/g, '').length
  return (
    <span key={text.replace(/\d/g, 'd')} className="rc-n">
      <span className="rc-sr">{text}</span>
      {[...text].map((ch, i) => /\d/.test(ch)
        ? <span key={i} className="rc-d" aria-hidden="true"><i>{ch}</i>
            <span style={{ '--k': --k, transform: `translateY(${-Number(ch) * 10}%)` } as CSSProperties}>{DIGITS}</span></span>
        : <span key={i} aria-hidden="true">{ch}</span>)}
    </span>
  )
}

// a recomputed pairing's change from the open one
function VsOpen({ cell, open }: { cell: ScenarioCell; open: ScenarioCell | null }) {
  if (!open || cell.scenario.id === open.scenario.id) return <i className="rc-dv o" title="the pairing you have open">open</i>
  const v = cell.score! - open.score!
  return <i className={`rc-dv ${v >= 0 ? 'up' : 'dn'}`} title="change from the pairing you have open">{v >= 0 ? '+' : '\u2212'}{formatTruncCompact(Math.abs(v), 1)}</i>
}

type Peek = { team: string } | { weapon: string } | null

// measure team DPR text to calculate --fit
const teamLine = (teamDpr: number | null) => {
  const text = teamDpr != null ? grp(teamDpr) : '-'
  return { text, fit: text.length + 5 }
}

// team damage from a cell's breakdown, when the build detail omits it
const teamDprFrom = (cell: ScenarioCell, detail: CellDetailResponse | undefined): number | null =>
  teamDamageOf(cell.dpr, cell.scenario.resonatorId, detail?.contribution?.team)

// scrolls just far enough to show a build's open benchmarks: down until the table's foot clears whatever floats over the
// bottom of the page, and never so far that the table's head goes under what covers its top: fixed or stuck layers
// found at the card's column, and sticky headers above the build, where they will stick
function revealBenchmarks(exin: Element) {
  const card = exin.querySelector('.fcard')
  if (!card) return
  let scroller: Element = document.scrollingElement ?? document.documentElement
  for (let node = card.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) { scroller = node; break }
  }
  const view = scroller === document.scrollingElement ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect()
  const box = card.getBoundingClientRect()
  const x = box.left + box.width / 2
  // a sticky or fixed layer over the card's column at y
  const covered = (y: number) => {
    for (let node = document.elementFromPoint(x, y); node && node !== scroller; node = node.parentElement) {
      const position = getComputedStyle(node).position
      if (position === 'sticky' || position === 'fixed') return true
    }
    return false
  }
  // the lowest layer in the top band and the highest in the bottom band, past any gaps between layers
  let top = view.top
  for (let y = view.top + 1; y < view.top + 320; y += 4) if (covered(y)) top = y + 4
  // a sticky header above the build covers the top only once it sticks: its offset and height then
  for (let node: Element | null = card; node && node !== scroller; node = node.parentElement) {
    for (let before = node.previousElementSibling; before; before = before.previousElementSibling) {
      const style = getComputedStyle(before)
      if (style.position === 'sticky' && style.top !== 'auto') top = Math.max(top, view.top + parseFloat(style.top) + before.getBoundingClientRect().height)
    }
  }
  let bottom = view.bottom
  for (let y = view.bottom - 1; y > view.bottom - 240; y -= 4) if (covered(y)) bottom = y - 4
  // the table ends in the overlay's bottom padding
  const foot = box.bottom - 34
  const head = (exin.querySelector('.cmpo-grid')?.getBoundingClientRect().top ?? box.top) - 6
  const by = Math.min(foot - bottom, head - top)
  if (by > 0) scroller.scrollBy({ top: by, behavior: document.documentElement.classList.contains('reduce-animation') ? 'auto' : 'smooth' })
}

export function BuildDetail({ x, mine, children }: { x: Opened; mine: boolean; children?: ReactNode }) {
  const { me } = useScope()
  const [pick, setPick] = useState<string | null>(null)
  // the build comparison over the card, which follows the open scenario
  const [comparing, setComparing] = useState(false)
  const detail = useComputed(x.buildId, () => loadDetail(x.buildId))
  const d = detail.value
  // the player's account, when the row or the detail has one
  const owner = { ...x, slug: x.slug ?? d?.slug }

  const best = d?.best ?? null
  const cellOf = (id: string | null | undefined) => id ? d?.cells.find((cell) => cell.scenario.id === id && scored(cell)) ?? null : null
  // a filtered board lists a build by the filter's team and weapon, which can differ from its best
  const picked = cellOf(pick) ?? cellOf(x.scenario?.id) ?? best
  // show the submitted build until a scenario has a score
  const card = useComputed<CardBuild>(d ? `${x.buildId}:${picked?.scenario.id ?? 'pending'}` : null, () => loadCard(d!, picked))
  // show the last card until the next one renders
  const [kept, setKept] = useState<{ buildId: string; cell: ScenarioCell | null; card: CardBuild } | null>(null)
  if (card.value && kept?.card !== card.value) setKept({ buildId: x.buildId, cell: picked, card: card.value })
  const shown = card.value ? { buildId: x.buildId, cell: picked, card: card.value } : kept?.buildId === x.buildId ? kept : null
  const drawing = !card.value && !card.error && !!shown
  // the drawn card element, for the card image actions
  const cardEl = useRef<HTMLElement | null>(null)

  const teams = d ? teamsOf(d, (cellOf(x.scenario?.id) ?? best)?.scenario.weaponId) : []
  const team = picked ? teams.find((t) => t.key === picked.scenario.teamKey) ?? null : null
  const weaponOrder = d ? [...new Set(d.cells.map((cell) => cell.scenario.weaponId))] : []
  const split = useComputed(d && picked ? `${x.buildId}|${picked.scenario.id}` : null, () => loadCell(d!, picked!))
  const contribution = split.value?.contribution ?? null
  const dpr = picked ? picked.dpr : x.dpr

  // delay clearing the preview between adjacent items
  const [peek, setPeek] = useState<Peek>(null)
  const leave = useRef(0)
  useEffect(() => () => window.clearTimeout(leave.current), [])
  const peekOn = (next: Peek) => () => { window.clearTimeout(leave.current); setPeek(next) }
  const peekOff = () => { window.clearTimeout(leave.current); leave.current = window.setTimeout(() => setPeek(null), 160) }
  const peekTeam = peek && 'team' in peek ? teams.find((t) => t.key === peek.team) ?? null : null
  const peekWeapon = peek && 'weapon' in peek ? peek.weapon : null
  // fall back to the team's best score when the selected weapon has none
  const headOf = (t: Team) => withWeapon(t, picked?.scenario.weaponId) ?? t.top
  // request a missing damage breakdown when the cell becomes visible
  const showing = !peek || !d ? [] : [
    ...(peekWeapon ? teams.map((t) => withWeapon(t, peekWeapon)) : peekTeam ? [headOf(peekTeam)] : []),
    ...(peekTeam ? weaponOrder.map((w) => withWeapon(peekTeam, w)) : peekWeapon && team ? [withWeapon(team, peekWeapon)] : []),
  ]
  const missing = [...new Map(showing.filter((c): c is ScenarioCell => !!c && c.teamDpr == null).map((c) => [c.scenario.id, c])).values()]
  const fetched = useQueries({ queries: missing.map((c) => lbq.cell(x.buildId, c.scenario.id)) })
  const teamDpr = (cell: ScenarioCell) => {
    if (cell.teamDpr != null) return cell.teamDpr
    const at = missing.findIndex((c) => c.scenario.id === cell.scenario.id)
    return at < 0 ? null : teamDprFrom(cell, fetched[at]?.data)
  }
  const scores = d ? d.cells.filter(scored).map((c) => c.score!) : []
  const lo = Math.min(...scores) - 2
  const hi = Math.max(...scores) + .5
  const along = (v: number) => `${(Math.max(0, Math.min(1, (v - lo) / Math.max(1e-9, hi - lo))) * 100).toFixed(1)}%`
  const bar = (score: number) => (
    <span className="rc-bar" aria-hidden="true" style={{ '--sw': along(score), '--op': picked?.score != null ? along(picked.score) : '-10%', ...scoreInk(score) } as CSSProperties}><i /></span>
  )
  const weapon = picked ? wpnOf(picked.scenario.weaponId) : null
  const rotation = picked ? rotationUrl(picked.scenario.id) : null
  const level = d?.snapshot.resonator.level ?? 90
  const compareOn = comparing && !!d && !!picked && !!team
  // a team tab's or weapon chip's corner tag: opens that scenario's benchmarks (a team's is its tab's scenario) and brings
  // the card into view; the lit chip tag, on the scenario they show, returns to the card
  const benchTag = (id: string, label: string, lit: boolean) => (
    <button type="button" className={`xb-bm${lit ? ' on' : ''}`} aria-pressed={lit} aria-label={lit ? 'Back to card' : `Benchmarks for ${label}`}
      onClick={(event) => {
        if (lit) { setComparing(false); return }
        setPick(id)
        setComparing(true)
        // once the benchmarks are drawn over the card
        const exin = event.currentTarget.closest('.exin')
        if (exin) requestAnimationFrame(() => requestAnimationFrame(() => revealBenchmarks(exin)))
      }}>
      <Scale aria-hidden="true" /><span className="xt-tip xb-tip" aria-hidden="true">{lit ? 'back to card' : 'benchmarks'}</span>
    </button>
  )

  return (
    <div className="exin" onClick={(event) => event.stopPropagation()}>
      <div className="exh">
        <span className="who"><img src={resFace(x.formId)} alt="" />
          <span><b>{resName(x.resonatorId)}</b><small>Lv {level}{d ? <Seq n={d.snapshot.resonator.sequence} /> : null}</small></span></span>
        <span className="xfg" title={x.rank != null && x.total ? shareSpan(x.rank, x.rank, x.total) : undefined}>
          <b>{x.rank != null ? <>#{grp(x.rank)}{x.total ? <small>of {grp(x.total)}</small> : null}</>
            : x.wouldRank != null ? <span className="wld">#{grp(x.wouldRank)}<small>of {grp(x.total + 1)}</small></span> : '-'}</b>
          <em>{x.rank != null ? 'board rank' : x.wouldRank != null ? 'rank if verified' : d?.verified === false ? 'unverified' : 'unranked'}</em></span>
        <span className="xfg"><b className={picked?.score != null ? 'xfg-sc' : undefined} style={picked?.score != null ? scoreInk(picked.score) : undefined}>{picked?.score != null ? pct1(picked.score) : '-'}</b>
          <em>{picked ? 'build score' : d?.scoringStatus === 'insufficient_data' ? "not supported yet" : d?.scoringStatus === 'scored' ? 'score unavailable' : 'score pending'}</em></span>
        <span className="xfg"><b>{dpr != null ? grp(dpr) : '-'}</b><em>DPR</em></span>
        <span className="owner">
          <PlayerRef who={owner}>{playerName(x)}</PlayerRef>
          <Region region={x.region} />
          <span className="date">uploaded {d ? dayText(d.submittedAt) : '-'}</span>
          <BuildTools buildId={x.buildId} resonatorId={x.resonatorId} formId={x.formId} uid={x.uid} name={x.name} anonymous={x.anonymous} mine={mine} hidden={Boolean(x.hidden)} verified={x.verified !== false} />
        </span>
      </div>

      {d?.verified === false ? (
        <p className="xuv">only you and staff can see this for now. <button type="button" className="lk" onClick={() => openSubmit()}>Submit its Kuro link</button></p>
      ) : null}

      {d && teams.length ? (
        <>
          <div className="xt" role="tablist" aria-label="Teams" style={{ '--n': teams.length } as CSSProperties}>
            {teams.map((t) => {
              const on = t.key === team?.key
              const names = t.mates.map(resName).join(' / ')
              const swap = peekWeapon ? withWeapon(t, peekWeapon) : null
              const head = headOf(t)
              const url = rotationUrl((head ?? t.cells[0]!).scenario.id)
              const go = url ? (
                <a className="xt-go" href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open the ${names} rotation on ${rotationSource(url)}`}>
                  <ArrowUpRight aria-hidden="true" /><span className="xt-tip" aria-hidden="true">rotation on {rotationSource(url)}</span>
                </a>
              ) : null
              if (!head) return (
                <span key={t.key} className="xt-c" role="presentation">
                  <span className="xt-tab dead" title={`${names}: ${unscoredText(d, t.cells)}`}>
                    <span className="xt-who"><span className="k-av">{t.mates.map((id) => <img key={id} src={resThumb(id)} alt="" decoding="async" />)}</span><span className="xt-nm">{names}</span></span>
                    <span className="xt-st">{unscoredText(d, t.cells)}</span>
                  </span>
                  {go}
                </span>
              )
              const shownTop = swap ?? head
              // show team damage on recomputed and hovered tabs, and DPR on the others
              const teamOn = !!swap || peekTeam === t
              const line = teamLine(teamDpr(shownTop))
              return (
                <span key={t.key} className="xt-c" role="presentation">
                  <button className={`xt-tab${on ? ' on' : ''}${head.scenario.id === best?.scenario.id ? ' best' : ''}${swap ? ' rc-alt' : ''}${peekTeam === t ? ' rc-src' : ''}${teamOn ? ' rc-team' : ''}`} role="tab" aria-selected={on}
                    style={teamOn ? { '--fit': line.fit } as CSSProperties : undefined}
                    title={`${names} with ${wpnOf(head.scenario.weaponId)?.name ?? 'its weapon'}`} onClick={() => { if (!on) setPick(head.scenario.id) }}
                    onPointerEnter={peekOn({ team: t.key })} onPointerLeave={peekOff} onFocus={peekOn({ team: t.key })} onBlur={peekOff}>
                    <span className="xt-who"><span className="k-av">{t.mates.map((id) => <img key={id} src={resThumb(id)} alt="" decoding="async" />)}</span><span className="xt-nm">{names}</span></span>
                    {swap ? <span className="xt-rk"><VsOpen cell={swap} open={picked} /></span>
                      : head.rank != null ? <span className="xt-rk">#{grp(head.rank)}</span> : null}
                    <div className="xt-g">
                      <span className="xt-dp">{teamOn ? <>{line.text} <em>team</em></> : <>{head.dpr != null ? grp(head.dpr) : '-'} <em>dpr</em></>}</span>
                      <span className="xt-sc" style={scoreInk(shownTop.score!)}><Rolling text={pct1(shownTop.score!)} /></span>
                    </div>
                    {bar(shownTop.score!)}
                  </button>
                  {go}
                  <MatrixMark scenario={head.scenario} at="tab" />
                  {benchTag(head.scenario.id, names, false)}
                </span>
              )
            })}
          </div>
        </>
      ) : null}

      <div className={`xf${d && teams.length ? '' : ' bare'}`}>
        {team ? (
          <div className="xw" role="tablist" aria-label="Weapons" style={{ '--n': weaponOrder.length } as CSSProperties}>
            {weaponOrder.map((weaponId) => {
              const cell = team.cells.find((c) => c.scenario.weaponId === weaponId)
              if (!cell) return null
              const w = wpnOf(weaponId)
              const on = cell.scenario.id === picked?.scenario.id
              const swap = peekTeam ? withWeapon(peekTeam, weaponId) : null
              const shownCell = swap ?? cell
              const teamOn = !!swap || peekWeapon === weaponId
              const line = teamLine(teamDpr(shownCell))
              if (!scored(cell)) return (
                <span key={weaponId} className="xw-c dead" title={`${w?.name ?? weaponId}: ${unscoredText(d!, [cell])}`}>
                  {w?.icon ? <img src={w.icon} alt="" /> : <i />}<b>{w?.name ?? weaponId}</b><em>{unscoredText(d!, [cell])}</em>
                </span>
              )
              return (
                <span key={weaponId} className="xw-k" role="presentation">
                <button className={`xw-c${on ? ' on' : ''}${cell.scenario.id === best?.scenario.id ? ' best' : ''}${swap ? ' rc-alt' : ''}${peekWeapon === weaponId ? ' rc-src' : ''}${teamOn ? ' rc-team' : ''}`} role="tab" aria-selected={on}
                  style={teamOn ? { '--fit': line.fit } as CSSProperties : undefined}
                  title={cell.rank != null ? `${w?.name ?? weaponId}: #${grp(cell.rank)}${cell.total ? ` of ${grp(cell.total)}` : ''} with this team and weapon` : undefined}
                  onClick={() => setPick(cell.scenario.id)}
                  onPointerEnter={peekOn({ weapon: weaponId })} onPointerLeave={peekOff} onFocus={peekOn({ weapon: weaponId })} onBlur={peekOff}>
                  {w?.icon ? <img src={w.icon} alt="" /> : <i />}<b>{w?.name ?? weaponId}</b>
                  <span className="xw-sc" style={scoreInk(shownCell.score!)}><Rolling text={pct1(shownCell.score!)} />
                    <small>{teamOn ? <VsOpen cell={shownCell} open={picked} /> : cell.dpr != null ? grp(cell.dpr) : '-'}</small></span>
                  <em>{teamOn ? <>{line.text} <span>team</span></>
                    : `${ROLE[cell.scenario.weaponRole] ?? cell.scenario.weaponRole}${cell.rank != null ? `, #${grp(cell.rank)}` : ''}`}</em>
                  {bar(shownCell.score!)}
                </button>
                {benchTag(cell.scenario.id, `${team.mates.map(resName).join(' / ')} with ${w?.name ?? weaponId}`, compareOn && on)}
                </span>
              )
            })}
          </div>
        ) : null}
        <ContextTrigger asChild ariaLabel="Card image actions" location="lb.card" context={cardEl}>
        <div className={`fcard${shown ? '' : ' none'}${drawing ? ' drawing' : ''}${compareOn ? ' cmpo-on' : ''}`}>
          {detail.error ? <>{detail.error}</>
            : !d ? <AppLdrVrly mode="inline" text="opening the build..." />
            : shown ? <>
                <LbCard build={shown.card} score={shown.cell?.score ?? null} damage={shown.cell?.dpr ?? null} holder={{ name: d.name, uid: d.uid }} look={d.card} cardRef={cardEl} />
                {drawing ? <span className="fcard-wait"><AppLdrVrly mode="inline" text="drawing the card..." /></span> : null}
              </>
            : card.error ? <>{card.error}</>
            : <AppLdrVrly mode="inline" text="drawing the card..." />}
          {card.error && shown ? <span className="fcard-err">{card.error}</span> : null}
          {compareOn ? <CompareBuilds buildId={x.buildId} cell={picked!} input={split.value?.input ?? null}
            team={teamDamageOf(picked!.dpr, picked!.scenario.resonatorId, contribution?.team)}
            title={`${team!.mates.map(resName).join(' / ')} with ${weapon?.name ?? picked!.scenario.weaponId}`} /> : null}
        </div>
        </ContextTrigger>
        {d && shown ? <CardActions cardRef={cardEl} ready={!drawing} name={`${resName(x.resonatorId)} ${x.buildId}`} resonatorId={x.resonatorId} mine={mine}
          compare={picked && team ? { on: comparing, toggle: () => setComparing((on) => !on) } : undefined} /> : null}
      </div>

      {d && picked && contribution && team ? (
        <section className="xb">
          <div className="xb-hd"><h3>Damage by attack</h3><span>{team.mates.map(resName).join(' / ')} with {weapon?.name ?? picked.scenario.weaponId}</span>
            {rotation ? <><a className="ref xb-rot" href={rotation} target="_blank" rel="noopener noreferrer" title={`open this rotation on ${rotationSource(rotation)}`}>Rotation<ArrowUpRight aria-hidden="true" /></a>
              <i className="xb-sep" aria-hidden="true" /></> : null}
            <span className="r">{grp(contribution.damage)} DPR</span></div>
          <DamageWaterfall resonatorId={d.snapshot.resonator.id} contribution={contribution} />
        </section>
      ) : null}

      {d && can(me?.account?.roles ?? [], 'lb.reports.review') ? <div className="xst"><ReadCheck buildId={x.buildId} original /></div> : null}

      {children}
    </div>
  )
}
