/*
  Author: Runor Ewhro
  description: scores one build in every scenario of its resonator and selects its best result, for local tools: the
               highest score, then the most damage, then the lowest scenario id, independent of row order.
*/

import type { ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import { canonicalResonatorId } from '@/domain/rotationActions/identities'
import { scoreScenario } from './scoreScenario'
import { clock, type ScenarioScore, type ScenarioScoringContext } from './types'

export function scenariosForResonator(defs: readonly ScenarioDef[], resonatorId: string): ScenarioDef[] {
  const scored = canonicalResonatorId(resonatorId)
  return defs.filter((def) => canonicalResonatorId(def.resonatorId) === scored)
}

type Rankable = Pick<ScenarioScore, 'scenarioId' | 'status' | 'score' | 'damage'>

export function pickBest<T extends Rankable>(rows: readonly T[]): T | null {
  let best: T | null = null
  for (const row of rows) {
    if (row.status !== 'ok' || row.score == null || row.damage == null) continue
    if (!best || row.score > best.score! ||
      (row.score === best.score && (row.damage > best.damage! ||
        (row.damage === best.damage && row.scenarioId < best.scenarioId)))) best = row
  }
  return best
}

export interface BuildScores {
  rows: ScenarioScore[]
  best: ScenarioScore | null
  // milliseconds per scenario, in row order
  ms: number[]
}

export async function scoreBuild(snapshot: BuildSnapshot, defs: readonly ScenarioDef[],
  context: ScenarioScoringContext): Promise<BuildScores> {
  const rows: ScenarioScore[] = []
  const ms: number[] = []
  for (const def of scenariosForResonator(defs, snapshot.resonator.id)) {
    const started = clock()
    rows.push(await scoreScenario(snapshot, def, context))
    ms.push(clock() - started)
  }
  return { rows, best: pickBest(rows), ms }
}
