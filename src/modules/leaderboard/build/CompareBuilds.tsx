/*
  Author: Runor Ewhro
  description: the build comparison laid over the card: the build between its 0% build and its 100% and 200% builds in
               the open scenario. built on request (GET /builds/:id/cells/:scenarioId/compare). every column carries
               each value's gain or loss against the reference column, the build until another is picked; the column
               under the pointer shows it as a percent of the reference value.
*/

import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { BuildStats, ScenarioCell } from '@/domain/leaderboard/api'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import { formatStatKeyLabel, statIconSrc } from '@/modules/simulation/api/buildPresentation'
import { ATTR_COLORS } from '@/modules/simulation/api/appearance'
import { formatTruncCompact } from '@/shared/lib/number'
import { lbq } from '../core/api/queries'
import { grp, pct1 } from '../core/text'
import { resAttr, resColor, scoreInk } from '../core/game'
import { compareColumns, type CompareColumn, type CompareColumns, type CompareGear, type CompareKey } from './compareColumns'
import { useComputed } from './cardLoad'

type StatKey = keyof BuildStats
type RowKey = 'dpr' | 'team' | StatKey

const COLS: Array<{ key: CompareKey; name: string; sub: string; score: number | null }> = [
  { key: 'baseline', name: '0%', sub: 'baseline', score: 0 },
  { key: 'build', name: 'Build', sub: '', score: null },
  { key: 'bench', name: '100%', sub: 'reference', score: 100 },
  { key: 'perfect', name: '200%', sub: 'maximum', score: 200 },
]
const STATS: StatKey[] = ['atk', 'hp', 'def', 'energyRegen', 'critRate', 'critDmg', 'attributeBonus', 'basicAttack', 'heavyAttack',
  'resonanceSkill', 'resonanceLiberation', 'critValue']
const LABEL: Record<RowKey, string> = {
  dpr: 'DPR', team: 'Team DPR', atk: 'ATK', hp: 'HP', def: 'DEF', energyRegen: 'Energy Regen', critRate: 'Crit Rate', critDmg: 'Crit DMG',
  attributeBonus: '', basicAttack: 'Basic ATK', heavyAttack: 'Heavy ATK', resonanceSkill: 'Res. Skill', resonanceLiberation: 'Res. Liberation',
  critValue: 'Crit Value', critGrade: '',
}
const ICON: Partial<Record<StatKey, string>> = {
  atk: 'atk', hp: 'hp', def: 'def', energyRegen: 'energyRegen', critRate: 'critRate', critDmg: 'critDmg', basicAttack: 'basicAtk',
  heavyAttack: 'heavyAtk', resonanceSkill: 'resonanceSkill', resonanceLiberation: 'resonanceLiberation',
}
// the rows a table holds before its first reading
const FIRST_ROWS: StatKey[] = ['atk', 'hp', 'def', 'energyRegen', 'critRate', 'critDmg', 'attributeBonus', 'critValue']
const PERCENT = new Set<RowKey>(['energyRegen', 'critRate', 'critDmg', 'attributeBonus', 'basicAttack', 'heavyAttack', 'resonanceSkill', 'resonanceLiberation'])
const DECIMAL = new Set<RowKey>([...PERCENT, 'critValue'])

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const valueOf = (col: CompareColumn | undefined, key: RowKey): number | null =>
  !col ? null : key === 'dpr' ? col.dpr : key === 'team' ? col.team : col.stats?.[key] ?? null
const text = (key: RowKey, v: number) => PERCENT.has(key) ? pct1(v) : key === 'critValue' ? formatTruncCompact(v, 1) : grp(v)
const zero = (v: number | null) => v == null || Math.abs(v) < 1e-9

// a value's gain or loss against the reference column's: none when either is unknown, "±0" within display rounding;
// `relative`: as a percent of the reference value
function gap(key: RowKey, v: number | null, ref: number | null, relative: boolean) {
  if (v == null || ref == null || (zero(v) && zero(ref))) return null
  const d = v - ref
  if (relative && zero(ref)) return null
  const size = relative ? Math.abs(d / ref) * 100 : Math.abs(d)
  if (size < (relative || DECIMAL.has(key) ? .05 : .5)) return <i className="eq">±0</i>
  const body = relative || PERCENT.has(key) ? pct1(size) : key === 'critValue' ? formatTruncCompact(size, 1) : grp(size)
  return d > 0 ? <i className="up">+{body}</i> : <i className="dn">{'\u2212'}{body}</i>
}

const ELEMENTS = new Set(['aero', 'glacio', 'electro', 'fusion', 'havoc', 'spectro'])

// the seal: the main echo in a ring of five arcs, one per echo in its sonata's colour, each echo's main stat outside
// its arc, the main echo's at the top; null draws the empty ring
const CX = 56, CY = 48, R = 31
const SLOTS = [0, 1, 2, 3, 4].map((i) => -90 + i * 72)
const at = (deg: number, r: number) => [CX + r * Math.cos(deg * Math.PI / 180), CY + r * Math.sin(deg * Math.PI / 180)] as const
const arcPath = (a0: number, a1: number) => {
  const [x0, y0] = at(a0, R), [x1, y1] = at(a1, R)
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`
}
const setInk = (ink: string | null) => `color-mix(in srgb, ${ink ?? 'var(--muted)'} 82%, var(--text))`

function Seal({ gear }: { gear: CompareGear | null }) {
  return (
    <span className="cmpo-seal" style={gear?.main?.ink ? { '--k': gear.main.ink } as CSSProperties : undefined}
      aria-label={gear ? gear.slots.map(({ key }) => formatStatKeyLabel(key)).join(', ') : undefined}>
      <svg viewBox="0 0 112 96" width="112" height="96" aria-hidden="true">
        {SLOTS.map((a, i) => {
          const slot = gear?.slots[i]
          return <path key={i} d={arcPath(a - 31, a + 31)} className={slot ? undefined : 'none'} style={slot ? { stroke: setInk(slot.ink) } : undefined} />
        })}
      </svg>
      <span className={`cmpo-por${gear ? '' : ' none'}`}>{gear?.main?.icon ? <img src={gear.main.icon} alt="" /> : null}</span>
      {gear?.slots.slice(0, 5).map(({ key }, i) => {
        const [x, y] = at(SLOTS[i]!, R + 11)
        return (
          <span key={i} className={`cmpo-sk${i === 0 ? ' lead' : ''}`} title={formatStatKeyLabel(key)} style={{ left: x - 6.5, top: y - 6.5 }}>
            <Glyph src={statIconSrc(key)} ink={ELEMENTS.has(key) ? ATTR_COLORS[key as keyof typeof ATTR_COLORS] : undefined} />
          </span>
        )
      })}
    </span>
  )
}

const Sets = ({ gear }: { gear: CompareGear }) => (
  <span className="cmpo-ss">
    {gear.sets.length ? gear.sets.map((set) => (
      <span key={set.id} className="cmpo-set" title={`${set.name} ${set.pieces}`} aria-label={`${set.name} ${set.pieces}`}>
        {set.icon ? <img src={set.icon} alt="" /> : null}<b>{set.pieces}</b>
      </span>
    )) : <span className="cmpo-dim">no set bonus</span>}
  </span>
)

function Glyph({ src, ink }: { src: string | null; ink?: string }) {
  return <span className="cmpo-g" style={src ? { '--m': `url(${src})`, ...ink ? { '--gc': ink } : {} } as CSSProperties : { visibility: 'hidden' }} />
}

const sameGear = (a: CompareColumn['gear'], b: CompareColumn['gear']) => !!a && !!b && a.main?.id === b.main?.id
  && a.sets.map((set) => `${set.id}:${set.pieces}`).join() === b.sets.map((set) => `${set.id}:${set.pieces}`).join()
  && a.slots.map((slot) => slot.key).join() === b.slots.map((slot) => slot.key).join()

export function CompareBuilds({ buildId, cell, input, team, title }: {
  buildId: string
  cell: ScenarioCell
  // the open scenario's scoring input, or null while it loads
  input: ScenarioInput | null
  // the build's team damage per loop from its breakdown, until the comparison names it
  team: number | null
  // "<team> with <weapon>"
  title: string
}) {
  const query = useQuery(lbq.cellCompare(buildId, cell.scenario.id))
  const reply = query.data
  const columns = useComputed<CompareColumns>(input ? `compare|${buildId}|${cell.scenario.id}|${reply ? 'built' : 'pending'}` : null,
    () => compareColumns(input!, { dpr: cell.dpr, team }, reply))
  // the scenario's last columns stay shown while the next reading computes
  const [kept, setKept] = useState<{ id: string; cols: CompareColumns } | null>(null)
  if (columns.value && kept?.cols !== columns.value) setKept({ id: cell.scenario.id, cols: columns.value })
  const cols = columns.value ?? (kept?.id === cell.scenario.id ? kept.cols : null)
  const pending = query.isPending
  const failed = query.isError

  // the column every other is measured against, and the one read as percents
  const [ref, setRef] = useState<CompareKey>('build')
  const [over, setOver] = useState<CompareKey | null>(null)
  const grid = useRef<HTMLDivElement | null>(null)
  const ticks = useRef<HTMLElement | null>(null)
  const home = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const box = grid.current
    if (!box) return
    const place = (mark: HTMLElement | null, key: CompareKey, pad: number) => {
      const head = box.querySelector<HTMLElement>(`.cmpo-hd .is-${key}`)
      if (!mark || !head) return
      mark.style.transform = `translateX(${head.offsetLeft - pad}px)`
      mark.style.width = `${head.offsetWidth + pad * 2}px`
      mark.style.height = `${box.offsetHeight}px`
    }
    place(home.current, ref, 0)
    place(ticks.current, over ?? ref, 2)
  })
  const keyAt = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>('[data-k]')?.dataset.k as CompareKey | undefined

  const attr = resAttr(cell.scenario.resonatorId)
  const label = (key: RowKey) => key === 'attributeBonus' ? `${cap(attr)} DMG` : LABEL[key]
  const icon = (key: RowKey) => key === 'dpr' || key === 'team' ? <Glyph src={null} />
    : key === 'attributeBonus' ? <Glyph src={statIconSrc(attr)} ink={resColor(cell.scenario.resonatorId)} />
    : <Glyph src={ICON[key] ? statIconSrc(ICON[key]!) : null} />
  // while a scenario's reading computes, the table keeps the last reading's rows so it holds its size
  const shape = cols ?? kept?.cols ?? null
  const rows: RowKey[] = ['dpr', 'team', ...shape ? STATS.filter((key) => COLS.some(({ key: col }) => !zero(valueOf(shape[col], key)))) : FIRST_ROWS]
  const waiting = (col: CompareKey, key: RowKey) => !cols || (col !== 'build' && pending && !(col === 'baseline' && key !== 'dpr' && key !== 'team'))
  const build = cols?.build

  return (
    <div className="cmpo" role="region" aria-label={`Benchmarks: ${title}`}>
      <div className="cmpo-ttl"><i /><h3>Benchmarks</h3><i /></div>
      <p className="cmpo-sub">{title}</p>
      <div ref={grid} className="cmpo-grid" role="table"
        onPointerOver={(event) => setOver(keyAt(event.target) ?? null)} onPointerLeave={() => setOver(null)}
        onClick={(event) => { const key = keyAt(event.target); if (key) setRef(key) }}>
        <i ref={home} className="cmpo-me" aria-hidden="true" />
        <i ref={ticks} className="cmpo-tk" aria-hidden="true" />
        <div className="cmpo-row cmpo-hd" role="row">
          <span role="columnheader" />
          {COLS.map(({ key, name, sub, score }) => {
            const v = key === 'build' ? cell.score : score
            return (
              <span key={key} role="columnheader" data-k={key} className={`is-${key}${key === ref ? ' on' : ''}`}>
                <button type="button" aria-pressed={key === ref} aria-label={`Measure against ${key === 'build' ? 'the build' : name}`}
                  onFocus={() => setOver(key)} onBlur={() => setOver(null)}>
                  <span className="n">{name}</span>
                  <span className="s" style={v != null ? scoreInk(v) : undefined}>{v != null ? pct1(v) : '-'}</span>
                  <span className="p">{key === 'build' ? cell.rank != null ? `#${grp(cell.rank)} of ${grp(cell.total ?? 0)}` : 'unranked' : sub}</span>
                </button>
              </span>
            )
          })}
        </div>
        <div className="cmpo-row cmpo-gear" role="row">
          <span role="rowheader"><span className="cmpo-sr">Echoes</span></span>
          {COLS.map(({ key }, i) => {
            const col = cols?.[key]
            if (!cols || (key !== 'build' && key !== 'baseline' && pending)) {
              return <span key={key} role="cell" data-k={key}><Seal gear={null} /><span className="cmpo-ss"><span className="cmpo-pl" style={{ '--i': i } as CSSProperties} /></span></span>
            }
            const gear = col?.gear
            if (!gear) return (
              <span key={key} role="cell" data-k={key}>
                <Seal gear={null} />
                <span className="cmpo-ss" />
                <span className="nm none">{key === 'baseline' ? 'No echoes' : '-'}
                  <span className="cmpo-dim">{key === 'baseline' ? 'bare kit and weapon' : failed ? "couldn't build this" : 'no reference card'}</span></span>
              </span>
            )
            const same = key !== 'build' && sameGear(gear, build?.gear ?? null)
            return (
              <span key={key} role="cell" data-k={key} className={`${same ? 'cmpo-same' : ''}${key !== 'build' && !pending ? ' cmpo-in' : ''}`} style={{ '--i': i } as CSSProperties}>
                <Seal gear={gear} />
                <Sets gear={gear} />
                <span className="nm">{gear.main?.name ?? 'No main echo'}</span>
              </span>
            )
          })}
        </div>
        {rows.map((key, r) => (
          <div key={key} className={`cmpo-row${r % 2 ? '' : ' z'}`} role="row">
            <span role="rowheader" className="cmpo-k">{icon(key)}{label(key)}</span>
            {COLS.map(({ key: col }, i) => {
              if (waiting(col, key)) return <span key={col} role="cell" className="cmpo-v" data-k={col}><b><span className="cmpo-pl" style={{ '--i': i } as CSSProperties} /></b><s /></span>
              const v = valueOf(cols?.[col], key)
              return (
                <span key={col} role="cell" className={`cmpo-v${col === ref ? ' me' : ''}${col !== 'build' && !pending ? ' cmpo-in' : ''}`} data-k={col} style={{ '--i': i } as CSSProperties}>
                  <b>{zero(v) ? <span className="cmpo-dim">–</span> : text(key, v!)}</b>
                  <s key={col === over ? 'r' : 'a'}>{col === ref ? null : gap(key, v, valueOf(cols?.[ref], key), col === over)}</s>
                </span>
              )
            })}
          </div>
        ))}
      </div>
      <p className="cmpo-ft">{pending ? 'building the 0%, 100% and 200% builds' : failed ? "couldn't build the benchmarks, try again in a bit" : null}</p>
    </div>
  )
}
