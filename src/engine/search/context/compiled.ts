/*
  Author: Runor Ewhro
  description: resolves the stats and combat modifiers for one optimizer target.
*/

import { lucielleErToggles } from '@/engine/search/score/lucielle'
import { enemyDefenseBase } from '@/engine/formulas/damageFactors.ts'
import type { EnemyProfile } from '@/domain/entities/appState.ts'
import { ATTR_ENEMY_RES, isNoEnemy } from '@/domain/entities/appState.ts'
import type {
  FinalStats,
  ModBuff,
  NegEffectKey,
  SkillArch,
  SkillDef,
  SkillTypeKey,
} from '@/domain/entities/stats.ts'
import { getScopedTargetSelection } from '@/domain/gameData/targetRouting'
import type { ResRuntime } from '@/domain/entities/runtime.ts'
import {
  ARCH_AERO,
  ARCH_DAMAGE,
  ARCH_ELECTRO,
  ARCH_FUSION,
  ARCH_GLACIO,
  ARCH_HACK,
  ARCH_HEAL,
  ARCH_SHIELD,
  ARCH_SPECTRO,
  ARCH_TUNE,
} from '@/engine/search/layout/constants.ts'
import { makeSkillDamage } from '@/engine/formulas/damage.ts'
import { isSkillImmune } from '@/engine/formulas/immunity.ts'
import { mergeSkillType, makeModBuff } from '@/engine/resolvers/buffPool.ts'
import { getNegEffectDef } from '@/engine/gameData/negativeEffects.ts'

// numeric inputs for scoring one target skill across candidate builds
export interface CompTargetSkill {
  archetype: number
  reflectingShadows?: boolean
  lucielleToggles?: number
  characterId: number
  sequence: number
  level: number
  enemyLevel: number
  enemyBaseRes: number
  enemyClass: number
  baseAtk: number
  baseHp: number
  baseDef: number
  statFinAtk: number
  statFinHp: number
  statFinDef: number
  statFinEr: number
  statCritRate: number
  statCritDmg: number
  statHealBosi: number
  statShieldna: number
  statDmgBonus: number
  statAmp: number
  statFlatDmg: number
  statFinalDmg: number
  statFinalDmg2: number
  resMult: number
  defMult: number
  dmgReduction: number
  statTuneBrcq: number
  statResShrd: number
  statDefGnr: number
  statDefShrd: number
  statDmgVuln: number
  scalingAtk: number
  scalingHp: number
  scalingDef: number
  scalingER: number
  hitScale: number
  hitCount: number
  multiplier: number
  flat: number
  fixedDmg: number
  skillHealBonus: number
  skillShield: number
  tuneRptrScl: number
  tuneRptrCrny: number
  tuneCritDmg: number
  negEfxMult: number
  negEfxFxdMv: number
  negEfxCritoo: number
  negEfxCritsa: number
  combatSpectro: number
  combatAero: number
  combatFusion: number
  combatGlacio: number
  combatElectro: number
  combatElecRage: number
}

// convert enemy resistance percent into the damage multiplier
function resistMult(enemyResPct: number): number {
  if (enemyResPct < 0) return 1 - enemyResPct / 200
  if (enemyResPct < 75) return 1 - enemyResPct / 100
  return 1 / (1 + 5 * (enemyResPct / 100))
}

// apply DEF ignore and shred to the selected enemy's base DEF
function defenseMult(
    charLvl: number,
    enemy: EnemyProfile,
    defIgnore: number,
    defShred: number,
): number {
  const enemyDefense = enemyDefenseBase(enemy) * (1 - defShred / 100) * (1 - defIgnore / 100)
  return (800 + 8 * charLvl) / (800 + 8 * charLvl + Math.max(0, enemyDefense))
}

// combine hit counts and multipliers, using one hit when the list is empty
function getSkillHits(
    skill: SkillDef,
    fallbackMult: number,
): { hitScale: number; hitCount: number } {
  if (skill.hits.length > 0) {
    return {
      hitScale: skill.hits.reduce((total, hit) => total + hit.multiplier * hit.count, 0),
      hitCount: skill.hits.reduce((total, hit) => total + hit.count, 0),
    }
  }

  if (fallbackMult <= 0) {
    return { hitScale: 0, hitCount: 0 }
  }

  return {
    hitScale: fallbackMult,
    hitCount: 1,
  }
}

// normalize optional skill-local buffs into a complete mod-buff object
function makeSkillBuffs(skill: SkillDef): ModBuff {
  return {
    ...makeModBuff(),
    ...(skill.skillBuffs ?? {}),
  }
}

// map high-level skill archetypes into compact numeric ids used by the optimizer
export function mapSkillArch(archetype: SkillArch): number {
  switch (archetype) {
    case 'healing':
      return ARCH_HEAL
    case 'shield':
      return ARCH_SHIELD
    case 'tuneRupture':
    case 'tuneConcord':
      return ARCH_TUNE
    case 'hack':
      return ARCH_HACK
    case 'spectroFrazzle':
      return ARCH_SPECTRO
    case 'aeroErosion':
      return ARCH_AERO
    case 'electroFlare':
      return ARCH_ELECTRO
    case 'glacioChafe':
      return ARCH_GLACIO
    case 'fusionBurst':
      return ARCH_FUSION
    case 'skillDamage':
    default:
      return ARCH_DAMAGE
  }
}

// read the enemy's base resistance for the skill element
function getEnemyRes(
    enemy: EnemyProfile,
    element: SkillDef['element'],
): number {
  if (isNoEnemy(enemy)) {
    return 0
  }

  return enemy.res[ATTR_ENEMY_RES[element]]
}

// build the multiplier buckets used by level-scaled damage skills
function makeLevelScale(options: {
  finalStats: FinalStats
  skill: SkillDef
  enemy: EnemyProfile
  level: number
  kind: 'tuneRupture' | 'hack'
}) {
  const { finalStats, skill, enemy, level, kind } = options
  const ignoresEnemy = isNoEnemy(enemy)
  const element = skill.element
  const baseRes = ignoresEnemy ? 0 : getEnemyRes(enemy, element)
  const attributeAll = finalStats.attribute.all
  const attrElement = finalStats.attribute[element]
  const skillTypeAll = finalStats.skillType.all
  const skillTypeBuff = mergeSkillType(finalStats.skillType, skill.skillType)
  const skillBuffs = makeSkillBuffs(skill)

  const resShred =
      attributeAll.resShred +
      attrElement.resShred +
      skillTypeAll.resShred +
      skillTypeBuff.resShred +
      skillBuffs.resShred

  const resIgnore = attributeAll.resIgnore + attrElement.resIgnore + skillTypeAll.resIgnore
      + skillTypeBuff.resIgnore + skillBuffs.resIgnore

  const defIgnore =
      finalStats.defIgnore +
      attributeAll.defIgnore +
      attrElement.defIgnore +
      skillTypeAll.defIgnore +
      skillTypeBuff.defIgnore +
      skillBuffs.defIgnore

  const defShred =
      finalStats.defShred +
      attributeAll.defShred +
      attrElement.defShred +
      skillTypeAll.defShred +
      skillTypeBuff.defShred +
      skillBuffs.defShred

  const dmgVuln =
      finalStats.dmgVuln +
      attributeAll.dmgVuln +
      attrElement.dmgVuln +
      skillTypeAll.dmgVuln +
      skillTypeBuff.dmgVuln +
      skillBuffs.dmgVuln

  const enemyResVl = ignoresEnemy ? 0 : baseRes - resShred - resIgnore
  const resMult = (!ignoresEnemy && baseRes === 100)
      ? 0
      : (ignoresEnemy ? 1 : resistMult(enemyResVl))

  const defMult = ignoresEnemy
      ? 1
      : defenseMult(level, enemy, defIgnore, defShred)

  return {
    resMult,
    defMult,
    dmgVuln,
    dmgBonus: finalStats.skillType[kind].dmgBonus,
    amplify: 0,
    finalDmg: finalStats.finalDmg,
    tuneBreakBoost: finalStats.tbb,
    critRate: kind === 'tuneRupture' ? (skill.tuneRuptureCritRate ?? 0) * 100 : 0,
    critDmg: kind === 'tuneRupture' ? (skill.tuneRuptureCritDmg ?? 1) * 100 : 100,
  }
}

// build the multiplier buckets used by negative-effect archetypes
function makeNegBase(options: {
  finalStats: FinalStats
  skill: SkillDef
  enemy: EnemyProfile
  level: number
  archetype: Extract<SkillDef['archetype'], 'spectroFrazzle' | 'aeroErosion' | 'fusionBurst' | 'glacioChafe' | 'electroFlare'>
}) {
  const { finalStats, skill, enemy, level, archetype } = options
  const ignoresEnemy = isNoEnemy(enemy)

  const element = archetype === 'spectroFrazzle'
      ? 'spectro'
      : archetype === 'aeroErosion'
          ? 'aero'
          : archetype === 'fusionBurst'
              ? 'fusion'
              : archetype === 'glacioChafe'
                  ? 'glacio'
              : 'electro'

  const baseRes = ignoresEnemy ? 0 : getEnemyRes(enemy, element)
  const attributeAll = finalStats.attribute.all
  const attrElement = finalStats.attribute[element]
  const ggrgFfctType = mergeSkillType(finalStats.skillType, skill.skillType as SkillTypeKey[])
  const negFfctBuff = finalStats.negativeEffect[archetype as NegEffectKey]
  const skillBuffs = makeSkillBuffs(skill)

  const resShred =
      attributeAll.resShred +
      attrElement.resShred +
      ggrgFfctType.resShred

  const defIgnore =
      ggrgFfctType.defIgnore +
      skillBuffs.defIgnore

  const defShred =
      finalStats.defShred +
      attributeAll.defShred +
      attrElement.defShred +
      ggrgFfctType.defShred

  const dmgVuln =
      finalStats.dmgVuln +
      attributeAll.dmgVuln +
      attrElement.dmgVuln +
      ggrgFfctType.dmgVuln

  const enemyResVl = ignoresEnemy ? 0 : baseRes - resShred
  const resMult = (!ignoresEnemy && baseRes === 100)
      ? 0
      : (ignoresEnemy ? 1 : resistMult(enemyResVl))

  const defMult = ignoresEnemy
      ? 1
      : defenseMult(level, enemy, defIgnore, defShred)

  const effectAmplify = finalStats.skillType[archetype].amplify + skillBuffs.amplify

  return {
    resMult,
    defMult,
    dmgVuln,
    dmgBonus: ggrgFfctType.dmgBonus,
    amplify: effectAmplify,
    finalDmg: finalStats.finalDmg,
    multiplier: negFfctBuff.multiplier,
    critRate: ((skill.negativeEffectCritRate ?? 0) * 100) + negFfctBuff.critRate,
    critDmg: ((skill.negativeEffectCritDmg ?? 1) * 100) + negFfctBuff.critDmg,
  }
}

// build the final compiled context consumed by packed optimizer evaluation
export function makeOptContext(options: {
  resonatorId: string
  runtime: ResRuntime
  skill: SkillDef
  finalStats: FinalStats
  enemy: EnemyProfile
  selectedTargets?: Record<string, string | null>
  activeResonatorId?: string
  combatState?: {
    spectroFrazzle?: number
    spctFrzz?: number
    aeroErosion?: number
    fusionBurst?: number
    glacioChafe?: number
    electroFlare?: number
    electroRage?: number
  }
}): CompTargetSkill {
  const { resonatorId, runtime, skill, finalStats, enemy, combatState } = options
  // apply Suisui's ER conversion to the selected recipient when all three controls are active
  const reflectingTarget = getScopedTargetSelection(options.selectedTargets, runtime.id, 'team:1110:reflecting_shadows')?.value
  const reflectingShadows = resonatorId === '1110'
    && (reflectingTarget ?? options.activeResonatorId ?? runtime.id) === runtime.id
    && ['ceaseless_landscape', 'rippling_waters', 'reflecting_shadows']
      .every(key => runtime.state.controls[`team:1110:${key}:active`])

  // start from the standard direct-damage context so common values are shared
  const direct = makeSkillDamage(
      finalStats,
      skill,
      enemy,
      runtime.base.level,
  )

  const enemyBaseRes = getEnemyRes(enemy, skill.element)

  // select the fallback multiplier for each damage type
  const hitInfo = skill.archetype === 'tuneRupture' || skill.archetype === 'hack'
      ? getSkillHits(skill, skill.tuneRuptureScale ?? 16)
      : skill.archetype === 'spectroFrazzle'
          || skill.archetype === 'aeroErosion'
          || skill.archetype === 'fusionBurst'
          || skill.archetype === 'glacioChafe'
          || skill.archetype === 'electroFlare'
          ? getSkillHits(skill, 1)
          : { hitScale: direct.hitScale, hitCount: direct.hitCount }

  // initialize with the standard direct-damage values
  let resMult = direct.resMult
  let defMult = direct.defMult
  let sttcCritRate = direct.critRate
  let sttcCritDmg = direct.critDmg
  let sttcDmgBns = direct.dmgBonus
  let sttcMplf = direct.amplify
  let statFinalDmg = direct.finalDmg
  let sttcTuneBrkB = finalStats.tbb
  let sttcDmgVuln = (direct.dmgVulnMult - 1) * 100
  let negFfctMltp = 0
  let negFfctFxdMv = 0
  let negFfctCritR = skill.negativeEffectCritRate ?? 0
  let negFfctCritD = skill.negativeEffectCritDmg ?? 1

  // override the shared defaults for archetypes with custom damage rules
  switch (skill.archetype) {
    // retain RES, vulnerability and Tune Break Boost while bypassing DEF, crit and ordinary bonuses
    case 'tuneConcord': {
      defMult = 1
      sttcCritRate = 0
      sttcCritDmg = 100
      sttcDmgBns = 0
      sttcMplf = 0
      statFinalDmg = finalStats.finalDmg
      break
    }

    case 'tuneRupture': {
      const buckets = makeLevelScale({
        finalStats,
        skill,
        enemy,
        level: runtime.base.level,
        kind: 'tuneRupture',
      })

      resMult = buckets.resMult
      defMult = buckets.defMult
      sttcCritRate = buckets.critRate
      sttcCritDmg = buckets.critDmg
      sttcDmgBns = buckets.dmgBonus
      sttcMplf = buckets.amplify
      statFinalDmg = buckets.finalDmg
      sttcTuneBrkB = buckets.tuneBreakBoost
      sttcDmgVuln = buckets.dmgVuln
      break
    }

    case 'hack': {
      const buckets = makeLevelScale({
        finalStats,
        skill,
        enemy,
        level: runtime.base.level,
        kind: 'hack',
      })

      resMult = buckets.resMult
      defMult = buckets.defMult
      sttcCritRate = buckets.critRate
      sttcCritDmg = buckets.critDmg
      sttcDmgBns = buckets.dmgBonus
      sttcMplf = buckets.amplify
      statFinalDmg = buckets.finalDmg
      sttcTuneBrkB = buckets.tuneBreakBoost
      sttcDmgVuln = buckets.dmgVuln
      break
    }

    case 'spectroFrazzle':
    case 'aeroErosion':
    case 'fusionBurst':
    case 'glacioChafe':
    case 'electroFlare': {
      const buckets = makeNegBase({
        finalStats,
        skill,
        enemy,
        level: runtime.base.level,
        archetype: skill.archetype,
      })

      resMult = buckets.resMult
      defMult = buckets.defMult
      sttcCritRate = buckets.critRate
      sttcCritDmg = buckets.critDmg
      sttcDmgBns = buckets.dmgBonus
      sttcMplf = buckets.amplify
      statFinalDmg = buckets.finalDmg
      sttcDmgVuln = buckets.dmgVuln
      negFfctMltp = buckets.multiplier
      negFfctFxdMv = skill.fixedMv ?? 0
      negFfctCritR = buckets.critRate / 100
      negFfctCritD = buckets.critDmg / 100
      break
    }

    default:
      break
  }

  // set resMult to zero for immune targets, excluding healing and shields
  if (
      skill.archetype !== 'healing'
      && skill.archetype !== 'shield'
      && isSkillImmune(finalStats.immunities, skill)
  ) {
    resMult = 0
  }

  return {
    archetype: mapSkillArch(skill.archetype),
    characterId: Number.parseInt(resonatorId, 10),
    sequence: runtime.base.sequence,
    level: runtime.base.level,
    enemyLevel: enemy.level,
    enemyBaseRes,
    enemyClass: enemy.class,

    baseAtk: direct.baseAtk,
    baseHp: direct.baseHp,
    baseDef: direct.baseDef,

    statFinAtk: direct.finalAtk,
    reflectingShadows,
    lucielleToggles: resonatorId === '1513'
      ? lucielleErToggles(runtime, skill.id, (options.activeResonatorId ?? runtime.id) === runtime.id)
      : undefined,
    statFinHp: direct.finalHp,
    statFinDef: direct.finalDef,
    statFinEr: direct.finalER,

    statCritRate: sttcCritRate,
    statCritDmg: sttcCritDmg,
    statHealBosi: finalStats.healingBonus,
    statShieldna: finalStats.shieldBonus,
    statDmgBonus: sttcDmgBns,
    statAmp: sttcMplf,
    statFlatDmg: finalStats.flatDmg,
    statFinalDmg,
    statFinalDmg2: finalStats.finalDmg2,

    resMult,
    defMult,
    dmgReduction: 1 + (sttcDmgVuln / 100),

    statTuneBrcq: sttcTuneBrkB,
    statResShrd: 0,
    statDefGnr: 0,
    statDefShrd: 0,
    statDmgVuln: sttcDmgVuln,

    scalingAtk: direct.scalingAtk,
    scalingHp: direct.scalingHp,
    scalingDef: direct.scalingDef,
    scalingER: direct.scalingER,

    hitScale: hitInfo.hitScale,
    hitCount: hitInfo.hitCount,
    multiplier: direct.multiplier,

    flat: skill.flat,
    fixedDmg: direct.fixedDmg,

    skillHealBonus: skill.skillHealingBonus ?? 0,
    skillShield: skill.skillShieldBonus ?? 0,

    tuneRptrScl: skill.tuneRuptureScale ?? 0,
    tuneRptrCrny: skill.tuneRuptureCritRate ?? 0,
    tuneCritDmg: skill.tuneRuptureCritDmg ?? 1,

    negEfxMult: negFfctMltp,
    negEfxFxdMv: negFfctFxdMv,
    negEfxCritoo: negFfctCritR,
    negEfxCritsa: negFfctCritD,

    combatSpectro: skill.stackMode === 'fixedMax' && skill.archetype === 'spectroFrazzle'
      ? skill.stackMax ?? getNegEffectDef('spectroFrazzle')
      : combatState?.spectroFrazzle ?? combatState?.spctFrzz ?? 0,
    combatAero: skill.stackMode === 'fixedMax' && skill.archetype === 'aeroErosion'
      ? skill.stackMax ?? getNegEffectDef('aeroErosion')
      : combatState?.aeroErosion ?? 0,
    combatFusion: skill.stackMode === 'fixedMax' && skill.archetype === 'fusionBurst'
      ? skill.stackMax ?? getNegEffectDef('fusionBurst')
      : combatState?.fusionBurst ?? 0,
    combatGlacio: skill.stackMode === 'fixedMax' && skill.archetype === 'glacioChafe'
      ? skill.stackMax ?? getNegEffectDef('glacioChafe')
      : combatState?.glacioChafe ?? 0,
    combatElectro: skill.stackMode === 'fixedMax' && skill.archetype === 'electroFlare'
      ? skill.stackMax ?? getNegEffectDef('electroFlare')
      : combatState?.electroFlare ?? 0,
    combatElecRage: combatState?.electroRage ?? 0,
  }
}
