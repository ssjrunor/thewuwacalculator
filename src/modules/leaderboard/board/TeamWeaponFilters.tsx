/*
  Author: Runor Ewhro
  description: the board head's team and weapon filters (keys 1-5 and Q W E R T), disabled when no build matches. a
               hovered or focused team shows its names and a link to its rotation under the row.
*/

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { ScenarioSummary } from '@/domain/leaderboard/api'
import { resFace, resName, wpnOf } from '../core/game'
import { matesOf } from '../core/rows'
import { Rule } from '../core/ui/PageHead'
import type { Filter } from '../core/boardFilter'
import { rotationSource, rotationUrl } from '../core/rotationLink'

// a ruleset has at most 5 teams and 5 weapons per resonator
export const MAX_OPTIONS = 5

// width in rem of a row of n wells (.lbs .wells: 3.4rem wells, 1rem apart)
const rowRem = (n: number) => Math.max(0, n * 4.4 - 1)

export const teamName = (s: ScenarioSummary, rid: string) => matesOf(s.members, rid).map(resName).join(' + ')

// `counts` maps t:<team> and w:<weapon> to their number of builds
export function TeamWeaponFilters({ rid, teams, weapons, counts, filter, set }: {
  rid: string
  teams: ScenarioSummary[]
  weapons: string[]
  counts: Record<string, number>
  filter: Filter
  set: (patch: Partial<Filter>) => void
}) {
  // the team under the pointer or focus and its well's place in the row; the line glides between wells once shown
  const [hover, setHover] = useState<{ rid: string; team: ScenarioSummary; left: number; mid: number; on: boolean; glide: boolean } | null>(null)
  const leave = useRef(0)
  useEffect(() => () => window.clearTimeout(leave.current), [])
  const show = (team: ScenarioSummary) => (event: { currentTarget: HTMLElement }) => {
    window.clearTimeout(leave.current)
    const well = event.currentTarget
    setHover((was) => ({ rid, team, left: well.offsetLeft, mid: well.offsetWidth / 2, on: true, glide: !!was?.on && was.rid === rid }))
  }
  const hide = () => {
    window.clearTimeout(leave.current)
    leave.current = window.setTimeout(() => setHover((was) => was && { ...was, on: false, glide: false }), 260)
  }
  const stay = () => window.clearTimeout(leave.current)
  const shown = hover?.rid === rid ? hover : null
  const url = shown ? rotationUrl(shown.team.id, filter.weapon) : null
  // the line starts under its well and is pulled left so it ends inside the row, clear of the portrait; the tick stays
  // on the well
  const row = useRef<HTMLDivElement>(null), line = useRef<HTMLDivElement>(null)
  const at = shown?.left, mid = shown?.mid, teamId = shown?.team.id
  useLayoutEffect(() => {
    const el = line.current
    if (!el || !row.current || at == null || mid == null) return
    const x = Math.max(0, Math.min(at, row.current.offsetWidth - el.offsetWidth))
    el.style.left = `${x}px`
    el.style.setProperty('--mid', `${at + mid - x}px`)
  }, [at, mid, teamId, url])

  return <>
            {teams.length ? <div className="h-rule" style={{ top: 150, width: `${Math.max(17, rowRem(teams.length))}rem` }}><Rule word="Team" /></div> : null}
            <div ref={row} className="wells m" style={{ top: 172 }}>
              {teams.map((t, i) => {
                const c = counts['t:' + t.teamKey] ?? 0
                return (
                  <button key={t.teamKey} className={c ? '' : 'none'} disabled={!c} title={c ? teamName(t, rid) : `${teamName(t, rid)}: no builds`} aria-pressed={filter.team === t.teamKey}
                    onClick={(event) => { event.stopPropagation(); set({ team: filter.team === t.teamKey ? null : t.teamKey }) }}
                    onPointerEnter={show(t)} onPointerLeave={hide} onFocus={show(t)} onBlur={hide}>
                    <span className={`k-well pair${filter.team === t.teamKey ? ' on' : ''}`}>
                      {matesOf(t.members, rid).map((id) => <img key={id} src={resFace(id)} alt="" />)}<span className="k-key">{i + 1}</span>
                    </span>
                  </button>
                )
              })}
            </div>
            <div ref={line} className={`h-rot m${shown?.on && url ? ' on' : ''}${shown?.glide ? ' glide' : ''}`} style={{ top: 226 }}
              onPointerEnter={stay} onPointerLeave={hide} aria-hidden={!(shown?.on && url)}>
              {shown ? <b>{teamName(shown.team, rid)}</b> : null}
              {url ? <a className="ref" href={url} target="_blank" rel="noopener noreferrer" title={`open this rotation on ${rotationSource(url)}`}
                tabIndex={shown?.on ? undefined : -1} onClick={(event) => event.stopPropagation()} onFocus={stay} onBlur={hide}>Open rotation<ArrowUpRight aria-hidden="true" /></a> : null}
            </div>
            {weapons.length ? <div className="h-rule" style={{ top: 258, width: `${Math.max(17, rowRem(weapons.length))}rem` }}><Rule word="Weapon" /></div> : null}
            <div className="wells m" style={{ top: 280 }}>
              {weapons.map((id, i) => {
                const c = counts['w:' + id] ?? 0, w = wpnOf(id)
                return (
                  <button key={id} className={c ? '' : 'none'} disabled={!c} title={c ? w?.name ?? id : `${w?.name ?? id}: no builds`} aria-pressed={filter.weapon === id}
                    onClick={(event) => { event.stopPropagation(); set({ weapon: filter.weapon === id ? null : id }) }}>
                    <span className={`k-well${filter.weapon === id ? ' on' : ''}`}>
                      {w?.icon ? <img className="wi" src={w.icon} alt={w.name} /> : null}<span className="k-key">{'QWERT'[i]}</span>
                    </span>
                  </button>
                )
              })}
            </div>
  </>
}
