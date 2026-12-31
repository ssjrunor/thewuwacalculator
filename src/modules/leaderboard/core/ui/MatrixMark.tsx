/*
  Author: Runor Ewhro
  description: the Endstate Matrix mark on a team (a build row, a team tab). its card opens from data-mx
               (previews/MatrixHover.tsx) and lists what each carrier's enhancement applied, and to whom.
*/

import type { CSSProperties } from 'react'
import type { ScenarioSummary } from '@/domain/leaderboard/api'
import { matrixApplied, type MatrixEffect } from '@/domain/leaderboard/matrix'
import { fmtSkllTypeL, skllTypeDspl } from '@/domain/gameData/skillTypes'
import { resName } from '../game'
import { useScope } from '../scope'

const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

// an effect's card text: what it adds, and when it applies for a timed one
export function effectText(e: MatrixEffect): { what: string; when: string | null } {
  if (e.kind === 'totalDmg') return { what: `+${e.value}% total DMG`, when: null }
  const scope = !e.scope ? 'DMG Bonus'
    : 'element' in e.scope ? `${cap(e.scope.element)} DMG`
    : `${skllTypeDspl[e.scope.skillType]?.label ?? fmtSkllTypeL(e.scope.skillType)} DMG`
  return { what: `${scope} +${e.value}%`, when: e.seconds ? `${e.seconds}s after Liberation` : null }
}

const toText = (e: MatrixEffect) => e.to.length > 1 ? 'the team' : resName(e.to[0]!)

// a team's mark: `row` sits in a build row's rank margin, `tab` on a team tab's corner. none for a team without a
// carrier, or before the live ruleset loads
export function MatrixMark({ scenario, at, style }: {
  scenario: Pick<ScenarioSummary, 'resonatorId' | 'members'>
  at: 'row' | 'tab'
  style?: CSSProperties
}) {
  const { live } = useScope()
  const applied = matrixApplied(scenario, live?.matrix)
  if (!applied.length) return null
  const label = `Endstate Matrix: ${applied.flatMap((a) => a.effects.map((e) => {
    const t = effectText(e)
    return `${resName(a.carrier)}'s ${t.what}${t.when ? ` for ${t.when}` : ''}, applied to ${toText(e)}`
  })).join('; ')}`
  return (
    <span className={`mxk mxk-${at}`} role="img" aria-label={label} style={style}
      data-mx={[scenario.resonatorId, ...scenario.members].join(',')}>
      <i className="mxk-i" aria-hidden="true" />
    </span>
  )
}
