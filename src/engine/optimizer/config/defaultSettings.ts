/*
  Author: Runor Ewhro
  description: derives default optimizer settings from the current runtime,
               selected target skill, and marginal stat weighting heuristics.
*/

import type { EnemyProfile } from '@/domain/entities/appState.ts'
import type { OptSets } from '@/domain/entities/optimizer.ts'
import type { ResRuntime } from '@/domain/entities/runtime.ts'
import type { SkillDef } from '@/domain/entities/stats.ts'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService.ts'
import { getDefaultRotation } from '@/data/catalog/gameDataService.ts'
import { makeRuntimeMap } from '@/engine/runtime/runtimeAdapters.ts'
import { makeStatWeights } from '@/engine/search/score/statWeights.ts'
import { listOptTrgt } from '@/engine/optimizer/target/skills.ts'
import { makeSkillCtx, prepareSkill } from '@/engine/pipeline/prepareRuntimeSkill.ts'

const ELEMENT_KEYS = [
  'glacio',
  'fusion',
  'electro',
  'aero',
  'spectro',
  'havoc',
] as const

const MAIN_STAT_IDS = [
  'atk%',
  'hp%',
  'def%',
  'er',
  'cr',
  'cd',
  'bonus',
  'healing',
] as const satisfies ReadonlyArray<OptSets['mainStatFilter'][number]>

// map internal stat-weight keys back into user-facing main-stat filter ids
function mapWeightKey(
  key: string,
): OptSets['mainStatFilter'][number] | null {
  if (key === 'atkPercent') return 'atk%'
  if (key === 'hpPercent') return 'hp%'
  if (key === 'defPercent') return 'def%'
  if (key === 'energyRegen') return 'er'
  if (key === 'critRate') return 'cr'
  if (key === 'critDmg') return 'cd'
  if (key === 'healingBonus') return 'healing'
  if (ELEMENT_KEYS.includes(key as (typeof ELEMENT_KEYS)[number])) return 'bonus'
  return null
}

// defaults prefer the strongest elemental bonus bucket.
function pickDefaultBonus(weights: Partial<Record<string, number>>): string | null {
  let bestKey: string | null = null
  let bestWeight = 0

  for (const key of ELEMENT_KEYS) {
    const weight = weights[key] ?? 0
    if (weight > bestWeight) {
      bestWeight = weight
      bestKey = key
    }
  }

  return bestKey
}

function makeTargetSkill(params: {
  runtime: ResRuntime
  runtimesById?: Record<string, ResRuntime>
  enemy: EnemyProfile
  selectedTargets?: Record<string, string | null>
}): SkillDef | null {
  const { runtime, runtimesById, enemy, selectedTargets } = params
  const targetSkill = listOptTrgt(runtime)[0] ?? null
  if (!targetSkill) {
    return null
  }

  const seed = getResSeedBy(runtime.id)
  if (!seed) {
    return null
  }

  const { context } = makeSkillCtx({
    runtime,
    seed,
    enemy,
    runtimesById: makeRuntimeMap(runtime, runtimesById),
    selectedTargets,
  })

  return prepareSkill(runtime, targetSkill.id, context)
}

// retain execution and search preferences when changing resonators.
// each new resonator derives its own target independently of search preferences.
export function preserveToggles(existing?: OptSets | null): Partial<OptSets> {
  if (!existing) {
    return {}
  }

  return {
    searchMode: existing.searchMode,
    enableGpu: existing.enableGpu,
    lowMemoryMode: existing.lowMemoryMode,
    resultsLimit: existing.resultsLimit,
    keepPercent: existing.keepPercent,
    excludeEquipped: existing.excludeEquipped,
  }
}

export function deriveOptSets(params: {
  runtime: ResRuntime
  runtimesById?: Record<string, ResRuntime>
  enemy: EnemyProfile
  selectedTargets?: Record<string, string | null>
}): Partial<OptSets> {
  const { runtime, runtimesById, enemy, selectedTargets } = params
  const defaultRotation = getDefaultRotation(runtime.id)
  const targetDefaults: Partial<OptSets> = {
    targetMode: defaultRotation ? 'combo' : 'skill',
    rotationMode: Boolean(defaultRotation),
    targetComboSourceId: defaultRotation ? `default:${runtime.id}` : null,
  }
  const targetSkill = listOptTrgt(runtime)[0] ?? null
  if (!targetSkill) {
    return targetDefaults
  }

  const preparedSkill = makeTargetSkill({
    runtime,
    runtimesById,
    enemy,
    selectedTargets,
  })
  if (!preparedSkill) {
    return {
      ...targetDefaults,
      targetSkillId: targetSkill.id,
    }
  }

  const seed = getResSeedBy(runtime.id)
  if (!seed) {
    return {
      ...targetDefaults,
      targetSkillId: targetSkill.id,
    }
  }

  const { context } = makeSkillCtx({
    runtime,
    seed,
    enemy,
    runtimesById: makeRuntimeMap(runtime, runtimesById),
    selectedTargets,
  })

  const weights = makeStatWeights({
    finalStats: context.finalStats,
    skill: preparedSkill,
    enemy,
    level: runtime.base.level,
    combat: runtime.state.combat,
  })

  const filterSet = new Set<OptSets['mainStatFilter'][number]>()
  for (const [key, value] of Object.entries(weights)) {
    if ((value ?? 0) <= 0) {
      continue
    }
    const filterKey = mapWeightKey(key)
    if (filterKey) {
      filterSet.add(filterKey)
    }
  }

  const characterId = Number.parseInt(runtime.id, 10)
  if (characterId === 1206 || characterId === 1209 || characterId === 1412 || characterId === 1505 || characterId === 1110 || characterId === 1512 || characterId === 1513) {
    filterSet.add('er')
  }

  if (characterId === 1212 || characterId === 1512 || characterId === 1513) {
    filterSet.add('hp%')
  }

  const selectedBonus = pickDefaultBonus(weights)
  if (selectedBonus) {
    filterSet.add('bonus')
  }

  return {
    ...targetDefaults,
    targetSkillId: targetSkill.id,
    mainStatFilter: MAIN_STAT_IDS.filter((key) => filterSet.has(key)),
    selectedBonus,
  }
}
