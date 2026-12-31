/*
  Author: Runor Ewhro
  description: the Endstate Matrix card for a team's mark (core/ui/MatrixMark.tsx): what each carrier's enhancement
               applied in that team, and to whom, with the game's text.
*/

import { useEffect, useLayoutEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import type { ScenarioSummary } from '@/domain/leaderboard/api'
import { matrixApplied } from '@/domain/leaderboard/matrix'
import { RichDscr } from '@/modules/simulation/api/appearance'
import { resName, resThumb } from '../core/game'
import { useScope } from '../core/scope'
import { effectText } from '../core/ui/MatrixMark'
import { addHoverSurface } from '../hover/intent'

// the card asks for no data, so it opens as quickly as a kit card
const MATRIX_DELAY_MS = 110
// how long the card stays after the pointer leaves the mark
const GRACE_MS = 70

function Card({ scenario }: { scenario: Pick<ScenarioSummary, 'resonatorId' | 'members'> }) {
  const { live } = useScope()
  const applied = matrixApplied(scenario, live?.matrix)
  return (
    <div className="mxc-card">
      <i className="mxk-i mxc-im" aria-hidden="true" />
      {applied.map((a) => (
        <section key={a.carrier} className="mxc-g">
          <div className="mxc-h"><i className="mxk-i" aria-hidden="true" /><b>Endstate Matrix</b>
            <span className="mxc-who"><img src={resThumb(a.carrier)} alt="" decoding="async" />{resName(a.carrier)}</span></div>
          <RichDscr className="mxc-d" description={a.matrix.description} />
          <div className="mxc-fx">
            {a.effects.map((e) => {
              const t = effectText(e)
              return (
                <div key={e.kind} className="mxc-r">
                  <span className="mxc-w">{t.what}{t.when ? <i>{t.when}</i> : null}</span>
                  <span className="mxc-to" title={e.to.map(resName).join(', ')}>
                    {e.to.map((id) => <img key={id} src={resThumb(id)} alt="" decoding="async" />)}
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

// the card's element and the mark it opened on; one layer mounts at a time, so one controller serves it
const c = {
  el: null as HTMLDivElement | null,
  mark: null as HTMLElement | null,
  on: false, shut: 0,
  place() {
    const el = c.el, mark = c.mark
    if (!el || !mark) return
    const r = mark.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight, m = 10
    let left = r.left - 12, top = r.bottom + 8
    // space for the submit bar at the bottom
    if (top + h > innerHeight - 72) top = r.top - h - 8
    left = Math.max(m, Math.min(left, innerWidth - w - m))
    el.style.translate = `${Math.round(left)}px ${Math.round(Math.max(m, top))}px`
    el.classList.toggle('up', top < r.top)
  },
  hide() {
    window.clearTimeout(c.shut)
    c.on = false; c.mark = null
    c.el?.classList.remove('on')
  },
}
const attach = (el: HTMLDivElement | null) => { c.el = el }

// one per page: opens a mark's card under it, or above it near the bottom of the window
export function MatrixHoverLayer() {
  const [team, setTeam] = useState<{ key: string; resonatorId: string; members: string[] } | null>(null)
  const location = useLocation()

  // a new team is laid out first, then placed
  useLayoutEffect(() => { if (c.on) c.place() }, [team])

  useEffect(() => {
    const removeSurface = addHoverSurface({
      selector: '[data-mx]',
      delay: MATRIX_DELAY_MS,
      isOpen: () => c.on,
      open: (mark) => {
        const key = mark.dataset.mx ?? ''
        const [resonatorId, ...members] = key.split(',')
        if (!resonatorId) return
        window.clearTimeout(c.shut)
        c.mark = mark; c.on = true
        setTeam((t) => t?.key === key ? t : { key, resonatorId, members })
        c.place()
        c.el?.classList.add('on')
      },
      leave: () => { window.clearTimeout(c.shut); c.shut = window.setTimeout(c.hide, GRACE_MS) },
      close: () => { if (c.on) c.hide() },
    })
    return () => {
      removeSurface()
      c.hide()
    }
  }, [])

  // closes when the page changes
  useEffect(() => { c.hide() }, [location.pathname, location.search])

  return (
    <div ref={attach} className="mxc" aria-hidden="true">
      {team ? <Card scenario={team} /> : null}
    </div>
  )
}
