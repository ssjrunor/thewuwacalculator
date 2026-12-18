/*
  Author: Runor Ewhro
  description: a run's displayed contribution: the scored resonator's own damage per rotation split by skill as in the
               rotation editor (its Tune Breaks included), with the team's side of the run (teamLedger.ts).
*/

import type { ScoredContribution } from '@/domain/leaderboard/api'
import type { FeatureResult } from '@/domain/gameData/contracts'
import type { ResRuntime } from '@/domain/entities/runtime'
import type { ProgramResult } from '@/engine/rotation/runTypes'
import { canonicalResonatorId } from '@/domain/rotationActions/identities'
import { getLoopAverageDivisor, sumRotTtls } from '@/engine/pipeline/rotationTotals'
import { teamLedger } from './teamLedger'

// the resonator's own damage by skill, with each loop averaged over its passes
export function scoredContribution(entries: readonly FeatureResult[], resonatorId: string): ScoredContribution {
  const own = entries.filter((entry) => canonicalResonatorId(entry.resonatorId) === canonicalResonatorId(resonatorId)
    && entry.aggregationType === 'damage')
  const damage = sumRotTtls(own).avg
  const features = new Map<string, ScoredContribution['features'][number]>()
  for (const entry of own) {
    const id = `${resonatorId}:${entry.skill.id}`
    const value = entry.avg / getLoopAverageDivisor(entry.loopRunCounts)
    const previous = features.get(id)
    if (previous) { previous.damage += value; previous.weightedDamage += value }
    else features.set(id, { resonatorId, skillId: id, label: entry.skill.label, tab: entry.skill.tab,
      skillType: entry.skill.skillType, damage: value, weightedDamage: value, sharePct: 0 })
  }
  return { damage, features: [...features.values()].map((feature) => ({ ...feature,
    sharePct: damage > 0 ? feature.damage / damage * 100 : 0 })).sort((a, b) => b.damage - a.damage) }
}

// the resonator's own split with the team's side of the same run
export function withTeam(result: ProgramResult, subject: ResRuntime, runtimesById: Record<string, ResRuntime>): ScoredContribution {
  return { ...scoredContribution(result.entries, subject.id), team: teamLedger(result, subject, runtimesById) }
}
