/*
  Author: Runor Ewhro
  description: the activity strip: upload counts per day and two-hour cell, with a readout on hover and a day filter
               on click.
*/

import { useState, type CSSProperties } from 'react'
import { dayLabel, entries, plural } from '../core/text'
import { clock, type Day } from './days'

export function Strip({ days, day, onDay }: { days: Day[]; day: string | null; onDay: (key: string) => void }) {
  const [hover, setHover] = useState<{ d: Day; h: number | null } | null>(null)
  // square-root scale, so a burst in one cell leaves the smaller cells visible
  const mx = Math.max(1, ...days.flatMap((d) => d.cells.map((x) => x.entries)))
  const all = days.reduce((n, d) => n + d.entries, 0)
  const tops = days.reduce((n, d) => n + d.tops, 0)
  const describe = (d: Day, h: number | null) => {
    const x = h == null ? d : d.cells[h]
    return <><b>{dayLabel(d.t)}{h == null ? null : `, ${clock(h * 2)} to ${clock(h * 2 + 2)}`}</b> {entries(x.entries)}{x.tops ? <>, <em className="t">{x.tops} at #1</em></> : null}</>
  }
  const picked = day ? days.find((d) => d.key === day) ?? null : null
  const last = days.length - 1
  return (
    <section className="avs" aria-label="Entries per day">
      <div className="avs-head">
        <span className="avs-read">{hover ? describe(hover.d, hover.h) : picked ? describe(picked, null)
          : <><b>Last {plural(days.length, 'day')}</b> {entries(all)}, <em className="t">{tops} at #1</em></>}</span>
        <span className="avs-key"><span>Fewer<i className="ramp" />More</span><span><i className="avs-c me" />Yours</span></span>
      </div>
      <div className="avs-plot" onMouseLeave={() => setHover(null)}>
        <span className="avs-hrs" aria-hidden="true"><i>00</i><i>06</i><i>12</i><i>18</i></span>
        {days.map((d, c) => {
          const dt = new Date(d.t)
          return (
            <button key={d.key} className={`avs-d${day === d.key ? ' on' : ''}${day && day !== d.key ? ' off' : ''}`} onClick={() => onDay(d.key)}
              onMouseEnter={() => setHover({ d, h: null })} onFocus={() => setHover({ d, h: null })} aria-label={`${dayLabel(d.t)}: ${entries(d.entries)}`}>
              <span className="avs-n">{d.entries ? d.entries.toLocaleString('en-US') : ''}</span>
              <span className="avs-cells">{d.cells.map((x, h) => (
                <i key={h} className={`avs-c${x.me ? ' me' : ''}`} onMouseEnter={() => setHover({ d, h })} onMouseLeave={() => setHover({ d, h: null })}
                  style={{ '--c': c, '--a': `${x.entries ? (8 + 80 * Math.sqrt(x.entries / mx)).toFixed(1) : 3.5}%` } as CSSProperties} />
              ))}</span>
              <span className="avs-ax" /><span className="avs-gap" />
              <span className="avs-x"><b>{c === last ? 'Today' : dt.getDate()}</b><i>{c === last ? '' : dt.toLocaleDateString('en-US', { weekday: 'short' })}</i></span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
