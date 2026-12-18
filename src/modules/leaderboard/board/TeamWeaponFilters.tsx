/*
  Author: Runor Ewhro
  description: the board head's team and weapon filters (keys 1-5 and Q W E R T), disabled when no build matches.
*/

import type { ScenarioSummary } from '@/domain/leaderboard/api'
import { resFace, resName, wpnOf } from '../core/game'
import { matesOf } from '../core/rows'
import { Rule } from '../core/ui/PageHead'
import type { Filter } from '../core/boardFilter'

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
  return <>
            {teams.length ? <div className="h-rule" style={{ top: 150, width: `${Math.max(17, rowRem(teams.length))}rem` }}><Rule word="Team" /></div> : null}
            <div className="wells m" style={{ top: 172 }}>
              {teams.map((t, i) => {
                const c = counts['t:' + t.teamKey] ?? 0
                return (
                  <button key={t.teamKey} className={c ? '' : 'none'} disabled={!c} title={c ? teamName(t, rid) : `${teamName(t, rid)}: no builds`} aria-pressed={filter.team === t.teamKey}
                    onClick={(event) => { event.stopPropagation(); set({ team: filter.team === t.teamKey ? null : t.teamKey }) }}>
                    <span className={`k-well pair${filter.team === t.teamKey ? ' on' : ''}`}>
                      {matesOf(t.members, rid).map((id) => <img key={id} src={resFace(id)} alt="" />)}<span className="k-key">{i + 1}</span>
                    </span>
                  </button>
                )
              })}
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
