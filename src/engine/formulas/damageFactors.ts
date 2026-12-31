/*
  Author: Runor Ewhro
  description: resolves skill modifiers, enemy DEF and resistance for damage calculations and formula breakdowns.
*/

import { ATTR_ENEMY_RES, isNoEnemy } from '@/domain/entities/appState.ts'
import type { EnemyProfile } from '@/domain/entities/appState.ts'
import type { FinalStats, ModBuff, SkillDef } from '@/domain/entities/stats.ts'
import { makeModBuff, mergeSkillType } from '@/engine/resolvers/buffPool.ts'

// convert an enemy resistance percentage into the game damage multiplier
export function resistMult(enemyResPct: number): number {
  // halve negative resistance and apply the reciprocal curve from 75% resistance
  if (enemyResPct < 0) return 1 - enemyResPct / 200
  if (enemyResPct < 75) return 1 - enemyResPct / 100
  return 1 / (1 + 5 * (enemyResPct / 100))
}

// defense shred and defense ignore reduce enemy defense as separate factors
export function defenseReduction(defIgnore: number, defShred: number): number {
  return (1 - defShred / 100) * (1 - defIgnore / 100)
}

// resolve the enemy resistance bucket for the skill's element
export function getEnemyRes(enemy: EnemyProfile, element: SkillDef['element']): number {
  if (isNoEnemy(enemy)) {
    return 0
  }

  return enemy.res[ATTR_ENEMY_RES[element]]
}

// normalize optional per-skill buffs into a complete modifier object
export function makeSkillBuffs(skill: SkillDef): ModBuff {
  return {
    ...makeModBuff(),
    ...(skill.skillBuffs ?? {}),
  }
}

// each listed enemy uses the same multiple of the standard DEF curve at every level
const defenseMultipliers: Readonly<Record<string, number>> = {
  '310001050': 0, // Outlaw
  '310001051': 0, // Outlaw
  '310001052': 0, // Outlaw
  '310001060': 0, // Deep Digger
  '310001070': 0, // Mirabelle MBD-01
  '310001140': 0, // Mirabelle MBD-01: Fractured
  '320000740': 2, // Wreck Shark
  '320000750': 2, // Wreck Shark: Blast
  '320000760': 2, // Wreck Shark: Swift
  '320000770': 2, // Iron Roar
  '320000780': 2, // Iron Roar: Fractured
  '320000790': 2, // Ibar V2: Laser
  '320000800': 2, // Ibar V2: Blast
  '320000810': 2, // Spiny Saucer
  '340000340': 2, // Ceto
  '340000350': 2, // Polemos
}

export function enemyDefenseBase(enemy: Pick<EnemyProfile, 'id' | 'level' | 'source'>): number {
  // custom targets use standard DEF even when their ID matches a catalog entry
  const scale = enemy.source === 'custom' ? 1 : defenseMultipliers[enemy.id] ?? 1
  return (8 * enemy.level + 792) * scale
}

export function calcBasePower(finalStats: FinalStats, skill: SkillDef): number {
  return (
    finalStats.atk.final * skill.scaling.atk +
    finalStats.hp.final * skill.scaling.hp +
    finalStats.def.final * skill.scaling.def +
    finalStats.energyRegen * skill.scaling.energyRegen
  )
}

export function sumHitScale(hits: SkillDef['hits']): number {
  return hits.reduce((total, hit) => total + hit.multiplier * hit.count, 0)
}

// resolve the hit list or use the supplied single-hit multiplier
export function resolveHits(skill: SkillDef, fallbackMult = 0): SkillDef['hits'] {
  if (skill.hits.length > 0) {
    return skill.hits
  }

  if (fallbackMult <= 0) {
    return []
  }

  return [{ count: 1, multiplier: fallbackMult }]
}

// modifiers for all attributes, the matching element, all skill types, matching types and the individual skill
export interface DamagePools {
  skillTypeAll: ModBuff
  skillTypeBuff: ModBuff
  attributeAll: ModBuff
  attrElement: ModBuff
  skillBuffs: ModBuff
}

export function gatherPools(finalStats: FinalStats, skill: SkillDef): DamagePools {
  return {
    skillTypeAll: finalStats.skillType.all,
    skillTypeBuff: mergeSkillType(finalStats.skillType, skill.skillType),
    attributeAll: finalStats.attribute.all,
    attrElement: finalStats.attribute[skill.element],
    skillBuffs: makeSkillBuffs(skill),
  }
}

// sum the five scoped contributions to a modifier before adding any global stat
export function layerModifier(pools: DamagePools, read: (pool: ModBuff) => number): number {
  return read(pools.attributeAll)
    + read(pools.attrElement)
    + read(pools.skillTypeAll)
    + read(pools.skillTypeBuff)
    + read(pools.skillBuffs)
}

export interface DamageFactors extends DamagePools {
  // base resistance of 100% grants immunity before resistance reduction
  zeroed: boolean
  ignoresEnemy: boolean
  baseRes: number
  resShred: number
  resIgnore: number
  enemyResVl: number
  resMult: number
  totalDefIgnore: number
  totalDefShred: number
  enemyDefBase: number
  enemyDefense: number
  defMult: number
  dmgBonusPrcn: number
  dmgBonusMult: number
  ampPrcn: number
  ampMult: number
  dmgVulnPct: number
  dmgVulnMult: number
  finalDmgPct: number
  finalDmg2Pct: number
  finalDmgMult: number
  finalDmg2Mult: number
  critRatePrcn: number
  critRate: number
  critDmgPrcn: number
  critDmg: number
}

// return both percentages and multipliers for the calculation and its breakdown
export function resolveDamageFactors(
  finalStats: FinalStats,
  skill: SkillDef,
  enemy: EnemyProfile,
  level: number,
): DamageFactors {
  const pools = gatherPools(finalStats, skill)
  const ignoresEnemy = isNoEnemy(enemy)
  const baseRes = ignoresEnemy ? 0 : getEnemyRes(enemy, skill.element)
  const zeroed = !ignoresEnemy && baseRes === 100

  // apply resistance reduction and ignore separately before evaluating the resistance curve
  const resShred = layerModifier(pools, (pool) => pool.resShred)
  const resIgnore = layerModifier(pools, (pool) => pool.resIgnore ?? 0)
  const enemyResVl = ignoresEnemy ? 0 : baseRes - resShred - resIgnore
  const resMult = zeroed ? 0 : (ignoresEnemy ? 1 : resistMult(enemyResVl))

  const totalDefIgnore = finalStats.defIgnore + layerModifier(pools, (pool) => pool.defIgnore)
  const totalDefShred = finalStats.defShred + layerModifier(pools, (pool) => pool.defShred)

  const enemyDefBase = ignoresEnemy ? 0 : enemyDefenseBase(enemy)
  const enemyDefense = ignoresEnemy
    ? 0
    : enemyDefBase * defenseReduction(totalDefIgnore, totalDefShred)
  const defMult = ignoresEnemy
    ? 1
    : (800 + 8 * level) / (800 + 8 * level + Math.max(0, enemyDefense))

  // sum the matching percentages before converting them to multipliers
  const dmgBonusPrcn = finalStats.dmgBonus + layerModifier(pools, (pool) => pool.dmgBonus)
  const ampPrcn = finalStats.amplify + layerModifier(pools, (pool) => pool.amplify)
  const dmgVulnPct = finalStats.dmgVuln + layerModifier(pools, (pool) => pool.dmgVuln)
  const finalDmgPct = finalStats.finalDmg + (skill.skillFinalDmg ?? 0)
  const finalDmg2Pct = finalStats.finalDmg2
  const critRatePrcn = finalStats.critRate + layerModifier(pools, (pool) => pool.critRate)
  const critDmgPrcn = finalStats.critDmg + layerModifier(pools, (pool) => pool.critDmg)

  return {
    ...pools,
    zeroed,
    ignoresEnemy,
    baseRes,
    resShred,
    resIgnore,
    enemyResVl,
    resMult,
    totalDefIgnore,
    totalDefShred,
    // include enemy DEF in the breakdown even when immunity prevents damage
    enemyDefBase: ignoresEnemy ? 0 : enemyDefenseBase(enemy),
    enemyDefense,
    defMult,
    dmgBonusPrcn,
    dmgBonusMult: 1 + dmgBonusPrcn / 100,
    ampPrcn,
    ampMult: 1 + ampPrcn / 100,
    dmgVulnPct,
    dmgVulnMult: 1 + dmgVulnPct / 100,
    finalDmgPct,
    finalDmg2Pct,
    finalDmgMult: 1 + finalDmgPct / 100,
    finalDmg2Mult: 1 + finalDmg2Pct / 100,
    critRatePrcn,
    critRate: critRatePrcn / 100,
    critDmgPrcn,
    critDmg: critDmgPrcn / 100,
  }
}
