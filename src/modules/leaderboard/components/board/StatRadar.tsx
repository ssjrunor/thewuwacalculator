/*
  Author: Runor Ewhro
  description: the board dial's stats view: a radar of the board's stat sample (the median build, the middle 80% and
               the top 10%) and the switch between builds and stats. on a board with a picture the ball draws the
               radar (ballChart.ts), and only the labels are here.
*/

import type { ReactNode } from 'react'
import type { BoardStatSample, BuildStats, SampledStat } from '@/domain/leaderboard/api'
import { formatTruncCompact } from '@/shared/lib/number'
import { grp, resAttr, SCALE_LABEL, scaleStat } from '../../model/format'
import { clamp } from '../../model/listed'
import type { RadarShape } from './dial'

const DEG = Math.PI / 180

export interface Axis {
  key: SampledStat
  name: string
  flat: boolean
  // the sample's values, best build first
  v: number[]
  med: number
  p10: number
  p90: number
  // the top 10%'s average
  top: number
  // where the spoke starts and ends: fixed per stat, so boards compare
  fix: [number, number]
}

// fixed spoke ranges per stat
const FIX: Record<SampledStat, [number, number]> = {
  atk: [1000, 3000], hp: [10000, 40000], def: [800, 2800], critRate: [0, 100], critDmg: [150, 350], attributeBonus: [0, 100],
  basicAttack: [0, 60], heavyAttack: [0, 60], resonanceSkill: [0, 60], resonanceLiberation: [0, 60], energyRegen: [100, 200],
}

const SAMPLED: readonly SampledStat[] = ['atk', 'hp', 'def', 'energyRegen', 'critRate', 'critDmg', 'attributeBonus', 'basicAttack', 'heavyAttack',
  'resonanceSkill', 'resonanceLiberation']

// a sample of the rows a list shows on its own (a name search, another sort): every row with stats, best score first
export function sampleOfRows(rows: ReadonlyArray<{ score: number; stats: BuildStats | null }>): BoardStatSample {
  const kept = rows.filter((row): row is { score: number; stats: BuildStats } => row.stats != null).sort((a, b) => b.score - a.score)
  return { at: kept.map((_, i) => i), stats: Object.fromEntries(SAMPLED.map((key) => [key, kept.map((row) => row.stats[key])])) as Record<SampledStat, number[]> }
}

// spokes clockwise from the top: the scaling stat, crit, the bonuses, energy regen last
export function statAxes(sample: BoardStatSample | undefined, rid: string, total: number): Axis[] | null {
  if (!sample?.at.length) return null
  const scale = scaleStat(rid), attr = resAttr(rid)
  const spokes: Array<[SampledStat, string, boolean]> = [
    [scale, SCALE_LABEL[scale], true], ['critRate', 'Crit Rate', false], ['critDmg', 'Crit DMG', false],
    ['attributeBonus', `${attr.charAt(0).toUpperCase()}${attr.slice(1)} DMG`, false], ['basicAttack', 'Basic ATK', false],
    ['heavyAttack', 'Heavy ATK', false], ['resonanceSkill', 'Res. Skill', false], ['resonanceLiberation', 'Liberation', false],
    ['energyRegen', 'Energy Regen', false],
  ]
  const cut = Math.max(1, Math.ceil(total * .1))
  const tops = Math.max(1, sample.at.filter((at) => at < cut).length)
  return spokes.map(([key, name, flat]) => {
    const v = sample.stats[key], s = [...v].sort((x, y) => x - y)
    const q = (p: number) => { const at = p * (s.length - 1), lo = Math.floor(at); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo) }
    const top = v.slice(0, tops).reduce((t, x) => t + x, 0) / tops
    return { key, name, flat, v, med: q(.5), p10: q(.1), p90: q(.9), top, fix: FIX[key] }
  })
}

export const statText = (a: Axis, v: number) => a.flat ? grp(v) : `${formatTruncCompact(v, 1)}%`
// a range in few characters, so a right-hand spoke's label stays clear of the notes: 238.8–285.9%
const statSpan = (a: Axis, lo: number, hi: number) => a.flat ? `${grp(lo)}–${grp(hi)}` : `${formatTruncCompact(lo, 1)}–${formatTruncCompact(hi, 1)}%`

export const spokeDeg = (j: number) => -90 + j * 40
// how far along its spoke a value stands
export const spokeShare = (a: Axis, v: number) => clamp((v - a.fix[0]) / (a.fix[1] - a.fix[0]))
// on a hovered spoke, the top 10% of its sampled builds; each is fanned a little so equal values stay apart
export const inTop = (a: Axis, i: number) => i < Math.max(1, Math.ceil(a.v.length * .1))
export const fanDeg = (j: number, i: number, top: boolean) => spokeDeg(j) + (((i * 37) % 11) - 5) * .55 * (top ? .5 : 1)

// points and outlines on one dial's spokes
function plot({ cx, cy, radar: { from, to } }: RadarShape) {
  const pt = (j: number, f: number): [number, number] => {
    const r = from + f * (to - from), an = spokeDeg(j) * DEG
    return [cx + Math.cos(an) * r, cy + Math.sin(an) * r]
  }
  const poly = (fs: number[]) => fs.map((f, j) => pt(j, f)).map(([x, y], j) => `${j ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('') + 'Z'
  return { pt, poly }
}

// the spoke under the pointer in the dial's own coordinates, or -1
export function spokeAt(x: number, y: number, { cx, cy, radar }: RadarShape): number {
  const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy)
  if (r < radar.from - 20 || r > radar.label + 28) return -1
  return spokeNear(dx, dy)
}

// the spoke in a direction from the radar's middle, or -1 between two
export function spokeNear(dx: number, dy: number): number {
  const deg = ((Math.atan2(dy, dx) / DEG) + 90 + 720) % 360, k = Math.round(deg / 40) % 9
  return Math.abs(((deg - k * 40 + 540) % 360) - 180) < 14 ? k : -1
}

// the angle a score tick folds onto: its nearest spoke, in the tick's own turn (ticks start at the top, 270°)
export const foldDeg = (deg: number) => 270 + Math.round((deg - 270) / 40) * 40

export function StatRadar({ axes, axis, shape, ball = false }: { axes: Axis[]; axis: number; shape: RadarShape; ball?: boolean }) {
  const { cx, cy, radar: { label } } = shape
  return (
    <g className={`gf${axis >= 0 ? ' ax' : ''}`}>
      {ball ? null : <Marks axes={axes} axis={axis} shape={shape} />}
      {axes.map((a, j) => {
        const an = spokeDeg(j) * DEG, c = Math.cos(an), s = Math.sin(an)
        // the ball's switch stands under it, between the two lowest labels
        const out = ball && s > .9 ? 1 : 0, x = cx + c * label + Math.sign(c) * out * 30, y = cy + s * label - out * 17
        const anchor = Math.abs(c) < .3 ? 'middle' : c > 0 ? 'start' : 'end', dy = s < -.5 ? -8 : s > .5 ? 8 : -2
        return (
          <g key={a.key}>
            <text className={`lb gf-l${j === axis ? ' on' : ''}`} x={x} y={y + dy} textAnchor={anchor}>{a.name}</text>
            <text className={`gf-v${j === axis ? ' m' : ''}`} x={x} y={y + dy + 12} textAnchor={anchor}>
              {j === axis ? statSpan(a, a.p10, a.p90) : statText(a, a.top)}
            </text>
          </g>
        )
      })}
    </g>
  )
}

function Marks({ axes, axis, shape }: { axes: Axis[]; axis: number; shape: RadarShape }) {
  const { cx, cy, radar: { from, to } } = shape
  const { pt, poly } = plot(shape)
  const sub = axes.map((a) => spokeShare(a, a.top))
  const band = poly(axes.map((a) => spokeShare(a, a.p90))) + poly(axes.map((a) => spokeShare(a, a.p10)))
  const hovered = axes[axis]
  return (
    <>
      {[0, .5, 1].map((f) => <path key={f} className="gf-g" d={poly(Array(9).fill(f))} />)}
      {axes.map((_, j) => {
        const [x0, y0] = pt(j, 0), [x1, y1] = pt(j, 1)
        return <line key={j} className={`gf-sp${j === axis ? ' on' : ''}`} x1={x0} y1={y0} x2={x1} y2={y1} />
      })}
      <path className="gf-band" d={band} />
      <path className="gf-med" d={poly(axes.map((a) => spokeShare(a, a.med)))} />
      <path className="gf-sub" d={poly(sub) + poly(Array(9).fill(0))} />
      {sub.map((f, j) => { const [x, y] = pt(j, f); return <circle key={j} className="gf-dot" cx={x} cy={y} r={2.6} /> })}
      {hovered ? (
        // every sampled build along the hovered spoke
        <g className="gf-all" key={axis}>
          {hovered.v.map((v, i) => {
            const top = inTop(hovered, i), an = fanDeg(axis, i, top) * DEG, r = from + spokeShare(hovered, v) * (to - from)
            return <circle key={i} className={top ? 'top' : undefined} cx={cx + Math.cos(an) * r} cy={cy + Math.sin(an) * r} r={top ? 2.1 : 1.6}
              style={{ animationDelay: `${(i / hovered.v.length * .25).toFixed(3)}s` }} />
          })}
        </g>
      ) : null}
    </>
  )
}

const RING = Array.from({ length: 16 }, (_, k) => {
  const a = (270 + k * 21) * DEG, l = 3 + (16 - k) / 16 * 3.5
  return <line key={k} x1={10 + Math.cos(a) * 4.2} y1={10 + Math.sin(a) * 4.2} x2={10 + Math.cos(a) * (4.2 + l)} y2={10 + Math.sin(a) * (4.2 + l)} />
})
const shape = (fs: number[]) => fs.map((f, k) => { const a = (-90 + k * 40) * DEG; return `${k ? 'L' : 'M'}${(10 + Math.cos(a) * 8 * f).toFixed(2)},${(10 + Math.sin(a) * 8 * f).toFixed(2)}` }).join('') + 'Z'
const RADAR = <><path className="g" d={shape(Array(9).fill(1))} /><path d={shape([.9, .75, .95, .8, .35, .3, .4, .55, .5])} /></>

// the builds/stats switch; the s key toggles it too
export function DialSwitch({ stats, onChange }: { stats: boolean; onChange: (stats: boolean) => void }) {
  const option = (on: boolean, label: string, title: string, glyph: ReactNode) => (
    <button type="button" role="radio" aria-checked={stats === on} title={title}
      onClick={(event) => { event.stopPropagation(); onChange(on) }}>
      <span className="gx-g"><svg viewBox="0 0 20 20" aria-hidden>{glyph}</svg></span>{label}
    </button>
  )
  return (
    <div className={`gx-sw${stats ? ' s' : ''}`} role="radiogroup" aria-label="Dial shows">
      <i className="gx-ind" aria-hidden />
      {option(false, 'Builds', 'Builds by score', RING)}
      {option(true, 'Stats', 'What the builds are built like (S)', RADAR)}
      <kbd className="k-key gx-k">S</kbd>
    </div>
  )
}
