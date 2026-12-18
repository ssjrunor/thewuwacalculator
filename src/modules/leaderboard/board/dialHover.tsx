/*
  Author: Runor Ewhro
  description: the hovered line or spoke of the board's dial and the components that show it, outside the board's
               state, so a pointer move renders only these.
*/

import { useLayoutEffect, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createStore } from '../core/store'
import { grp, pct1, playerName, share } from '../core/text'
import { Region } from '../core/ui/marks'
import { BALL, RING, type Tick } from './dial'
import { DialSwitch, StatRadar, statAxes, statText } from './StatRadar'

interface DialPoint { hov: number; spoke: number }
export const NOWHERE: DialPoint = { hov: -1, spoke: -1 }

export function dialStore() {
  const point = createStore<DialPoint>(NOWHERE)
  return {
    get: point.get,
    subscribe: point.subscribe,
    set: (next: Partial<DialPoint>) => point.set((was) => {
      const merged = { ...was, ...next }
      return merged.hov === was.hov && merged.spoke === was.spoke ? was : merged
    }),
  }
}
export type Dial = ReturnType<typeof dialStore>
type StatAxes = NonNullable<ReturnType<typeof statAxes>>
const useDial = (dial: Dial) => useSyncExternalStore(dial.subscribe, dial.get)

// a legend for the radar's outlines
const LEGEND = <span className="k-sub gx-lg"><i className="gx-top" />top 10%<i className="gx-med" />median</span>

// the tip for the hovered line; once drawn, the dial positions it (onShown)
export function DialTip({ dial, ticks, filtered, T, tipRef, onShown }: { dial: Dial; ticks: Tick[]; filtered: boolean; T: number
  tipRef: RefObject<HTMLDivElement | null>; onShown: () => void }) {
  const { hov, spoke } = useDial(dial)
  const ht = ticks[hov]
  useLayoutEffect(() => { onShown() }, [hov, spoke, ht, onShown])
  return (
    <div className={`tip${ht ? ' on' : ''}`} ref={tipRef}>
      {ht ? <>
        {!filtered && T ? <span className="shr">{share(ht.rank, T)}%</span> : null}
        {ht.row
          ? <><span className="k-n">#{grp(ht.row.rank)}</span><Region region={ht.row.region} />{playerName(ht.row)}<b className="k-b">{pct1(ht.row.score)}</b>{ht.row.dpr != null ? <em>{grp(ht.row.dpr)} DPR</em> : null}</>
          : <><span className="k-n">#{grp(ht.rank)}</span><em>build score {pct1(ht.score)}</em></>}
      </> : null}
    </div>
  )
}

export function RingLines({ dial, ticks }: { dial: Dial; ticks: Tick[] }) {
  const { hov } = useDial(dial)
  return <>{ticks.map((t, i) => <line key={i} className={`t ${t.cls}${i === hov ? ' hov' : ''}`} />)}</>
}

export function DialRadar({ dial, axes, flip, ball }: { dial: Dial; axes: StatAxes; flip: boolean; ball: boolean }) {
  const { spoke } = useDial(dial)
  return <StatRadar axes={axes} axis={flip ? spoke : -1} shape={ball ? BALL : RING} ball={ball} />
}

// the hint for opening the picture, hidden while a line is hovered
export function PictureHint({ dial, ticks }: { dial: Dial; ticks: Tick[] }) {
  const { hov } = useDial(dial)
  return ticks[hov] ? null : <i className="lns-h m cx" title="View the picture (A)" style={{ left: BALL.cx, top: BALL.cy - BALL.r, width: BALL.r * 2, height: BALL.r * 2 }} />
}

// where the hovered spoke's stat shows: under the ball, or in the ring's middle
export function SpokeMedian({ dial, axes }: { dial: Dial; axes: StatAxes }) {
  const { spoke } = useDial(dial)
  return axes[spoke] ? <span className="k-sub"><em>{statText(axes[spoke], axes[spoke].med)}</em>{axes[spoke].name} median</span> : LEGEND
}
export function RingCore({ dial, axes, flip, listN, onFlip, children }: { dial: Dial; axes: StatAxes | null; flip: boolean; listN: number
  onFlip: (stats: boolean) => void; children: ReactNode }) {
  const { spoke } = useDial(dial)
  const on = flip && axes ? axes[spoke] : undefined
  return (
    <div className={`core m cx${on ? ' gx-ax' : ''}`} style={{ left: RING.cx, top: 256 }}>
      {flip && axes
        ? on
          // show the median build's value in the count's place on a hovered spoke
          ? <><div className="k-fig m-fig">{statText(on, on.med)}</div><span className="k-sub">{on.name} median</span></>
          : <><div className="k-fig m-fig">{grp(listN)}</div>{LEGEND}</>
        : children}
      {axes ? <DialSwitch stats={flip} onChange={onFlip} /> : null}
    </div>
  )
}
