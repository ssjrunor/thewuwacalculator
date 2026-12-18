/*
  Author: Runor Ewhro
  description: selects the offline anchor state a build is scored against: in a `need` scenario, the highest state at
               or below the build's final energy regen (one state per 0.4% in the team's range), so its reference
               builds never have more energy regen; `search` and `none` scenarios have one state. a build below the
               range is repaired first (anchorErRequirement, evaluation/erRepair.ts), or uses the lowest state without
               a repair.
*/

import type { AnchorState, ScenarioAnchorsFile } from '@/domain/leaderboard/ruleset'
import type { ErRequirement } from '@/engine/evaluation/report'
import { validAnchors } from './scoreFormula'

// the state's key inside its scenario, stored with a score for rollout comparison
const anchorStateKey = (sequence: number, state: Pick<AnchorState, 'er'>) =>
  `s${sequence}|${state.er == null ? 'er-' : `er${state.er.toFixed(1)}`}`

// tolerance for float noise between a build's float32 energy regen and a state's
const ER_TOLERANCE = 1e-4

// the case's energy regen requirement (evaluation/report.ts measureProgramDamage): the character screen energy regen
// of its reference builds (for need, its lowest state; for search, its floor), and the in-fight energy regen of the
// reference build's runtime buffs (`buff`, 0 without any). null for none, or for a search ruleset without a floor
export function anchorErRequirement(file: ScenarioAnchorsFile, sequence: number): ErRequirement | null {
  const entry = file.sequences[String(sequence)]
  if (!entry?.states.length) return null
  const target = file.mode === 'need' ? Math.min(...entry.states.map((state) => state.er!))
    : file.mode === 'search' ? entry.floor ?? null : null
  return target != null && Number.isFinite(target)
    ? { target, below: target - ER_TOLERANCE, buff: entry.buff ?? 0 } : null
}

export function anchorStateFor(file: ScenarioAnchorsFile, sequence: number, energyRegen: number)
  : { key: string; state: AnchorState } | null {
  const states = file.sequences[String(sequence)]?.states
  if (!states?.length) return null
  if (file.mode !== 'need') return { key: anchorStateKey(sequence, states[0]!), state: states[0]! }
  // the highest state the build reaches, else the lowest
  let best: AnchorState | null = null
  let least = states[0]!
  for (const state of states) {
    if (state.er! < least.er!) least = state
    if (state.er! <= energyRegen + ER_TOLERANCE && (!best || state.er! > best.er!)) best = state
  }
  const state = best ?? least
  return { key: anchorStateKey(sequence, state), state }
}

export function verifiedAnchorFor(file: ScenarioAnchorsFile, sequence: number, energyRegen: number) {
  const hit = anchorStateFor(file, sequence, energyRegen)
  if (hit?.state.exact !== true) return null
  const anchors = { baselineDamage: hit.state.baseline, benchDamage: hit.state.bench, perfectDamage: hit.state.perfect }
  return validAnchors(anchors) ? { anchorKey: hit.key, anchors } : null
}
