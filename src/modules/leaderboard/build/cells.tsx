/*
  Author: Runor Ewhro
  description: the columns and cells of a build row, shared by every build list: column widths, the head with its sort
               buttons, teammates and weapon, active sets and stat numbers.
*/

import type { CSSProperties, ReactNode } from 'react'
import { getSntSetIco, getSntSetNam } from '@/data/gameData/catalog/sonataSets'
import { makeEffectiveSetPlan } from '@/engine/gameData/sonataPlan'
import { getCvToneColor } from '@/modules/simulation/api/buildPresentation'
import { formatTruncCompact } from '@/shared/lib/number'
import { resName, resThumb, SCALE_LABEL, wpnOf, wpnThumb, type ScaleStat } from '../core/game'
import { teammates, type Listed, type Row } from '../core/rows'
import { grp, pct1 } from '../core/text'
import { khCell, khMate, khSet, khWeapon, sdCell, type PanelKind } from '../core/ui/hoverMarks'

export interface RowOpts {
  // activity: the time and what happened
  lead?: { kind: 'top' | 'up'; text: string }
  // a resonator cell, for lists that span boards
  res?: boolean
  // one player's own list, without a player column
  self?: boolean
  // the row represents its board (the boards index), so opening it and its menu open the board
  opens?: 'board'
  // one page-specific cell before DPR, with its column width
  extra?: ReactNode
  extraLabel?: string
  xw?: string
}

// every column except the player's has the width of its longest known content: "23:59", "999,999" (or "Unranked"),
// "Yangyang: Xuanling", two teammates + weapon (and the "Team & weapon" label), three set icons, "100.0/400.0",
// "399", an HP "39,999", "250.0%", "1,234,567", an SSS "199.9%"; the player's name, or the resonator's on one
// player's own list, takes the remaining width
export const rowColumns = (o: RowOpts) => [o.lead && '3rem', '3.4rem', o.res && (o.self ? 'minmax(9.2rem, 1fr)' : '9.2rem'), !o.self && 'minmax(8rem, 1fr)', '3.2rem', '5.1rem',
  '3.8rem', '5.2rem', '1.5rem', '3rem', '3rem', o.extra != null && (o.xw ?? '7rem'), '4.7rem', '4.6rem'].filter(Boolean).join(' ')





// a build without a scenario shows only its card's weapon
export function CardWeapon({ weaponId }: { weaponId: string | null | undefined }) {
  const weapon = weaponId ? wpnOf(weaponId) : null
  return <span className="k-kit">{weapon?.icon ? <img className="w" src={wpnThumb(weapon)} alt={weapon.name} decoding="async" {...khWeapon(weapon.id)} /> : null}</span>
}

// the row's teammates and weapon; with the build id, each opens its hover card (previews/KitHover.tsx)
export function Kit({ x }: { x: Pick<Listed, 'resonatorId' | 'scenario'> & { buildId?: string } }) {
  const weapon = wpnOf(x.scenario.weaponId)
  const hover = Boolean(x.buildId)
  return (
    <span className="k-kit" {...(x.buildId ? khCell(x.buildId, x.scenario.id, x.resonatorId, x.scenario.members) : {})}>
      {teammates(x).map((id) => <img key={id} src={resThumb(id)} alt={resName(id)} decoding="async" {...(hover ? khMate(id) : {})} />)}
      {weapon?.icon ? <img className="w" src={wpnThumb(weapon)} alt={weapon.name} decoding="async" {...(hover ? khWeapon(weapon.id) : {})} /> : null}
    </span>
  )
}

export function Sets({ x }: { x: Pick<Listed, 'sets'> }) {
  // the sets with an active bonus, or all of them on a card of single pieces
  const on = makeEffectiveSetPlan(x.sets.map(set => [set.id, set.pieces] as const))
    .map(set => ({ id: set.setId, pieces: set.pieces }))
  return (
    <span className="k-sets">
      {(on.length ? on : x.sets).map((set) => {
        const icon = getSntSetIco(set.id)
        const label = `${getSntSetNam(set.id)} ${set.pieces}pc`
        return icon ? <img key={set.id} src={icon} alt={label} {...khSet(set.id, set.pieces)} /> : null
      })}
    </span>
  )
}

// CR / CD, crit value in the app's CV colours, the resonator's scaling stat (ATK, HP or DEF) and ER, with a dash for
// a build without stats. `tag` labels the stat in lists across boards; `hover` is the row for the stat panel
// (previews/StatPanel.tsx)
export function StatCells({ s, stat, tag, hover }: { s: Listed['stats']; stat: ScaleStat; tag?: boolean; hover?: Row }) {
  const dock = (kind: PanelKind) => hover ? sdCell(hover, kind) : {}
  return (
    <>
      <span className="k-n" {...dock('crit')}>{s ? `${formatTruncCompact(s.critRate, 1)}/${formatTruncCompact(s.critDmg, 1)}` : '-'}</span>
      <span className="k-n r cv" style={s?.critGrade != null ? { '--cvt': getCvToneColor(s.critGrade) } as CSSProperties : undefined} {...dock('cv')}>{s ? formatTruncCompact(s.critValue, 0) : '-'}</span>
      <span className={`k-n r${tag ? ' k-st' : ''}`} {...dock('stat')}>{s ? grp(s[stat]) : '-'}{tag && s ? <em>{SCALE_LABEL[stat]}</em> : null}</span>
      <span className="k-n r" {...dock('er')}>{s ? pct1(s.energyRegen) : '-'}</span>
    </>
  )
}

// `stat` is a board's scaling stat; lists spanning boards head the column "Stat", with no sort across stats
export function BuildHead({ o, stat = 'atk', sort, onSort }: { o: RowOpts; stat?: ScaleStat; sort?: string; onSort?: (key: string) => void }) {
  const cell = (label: string, key?: string, right?: boolean) => onSort && key
    ? <span className={right ? 'r' : ''}><button className={sort === key ? 'on' : ''} onClick={() => onSort(key)}>{label}</button></span>
    : <span className={right ? 'r' : ''}>{label}</span>
  return (
    <div className="colh brow" style={{ gridTemplateColumns: rowColumns(o) }}>
      {o.lead ? <span>When</span> : null}
      <span className="rk-ix">{onSort ? <button className={sort === 'rank' ? 'on' : ''} onClick={() => onSort('rank')} title="Rank">#</button> : '#'}</span>
      {o.res ? cell('Resonator', 'res') : null}
      {o.self ? null : <span>Player</span>}<span>Sequence</span><span>Team & weapon</span><span>Set</span>
      {cell('CR / CD')}{cell('CV', 'cv', true)}{o.res ? cell('Stat', undefined, true) : cell(SCALE_LABEL[stat], 'stat', true)}{cell('ER', 'er', true)}
      {o.extra != null ? <span>{o.extraLabel}</span> : null}
      {cell('DPR', 'dmg', true)}{cell('Score', 'score', true)}
    </div>
  )
}
