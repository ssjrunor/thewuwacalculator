/*
  Author: Runor Ewhro
  description: computes final stats from base stats, weapon base attack,
               and a unified buff pool.
*/

import type {
  ResBaseStats,
  UnifiedBuffPool,
  FinalStats,
} from '@/domain/entities/stats'

// combine base stats, weapon attack, and pooled buffs into final stats
export function calcFinalStats(
    baseStats: ResBaseStats,
    pool: UnifiedBuffPool,
    wpnBaseAtk: number,
): FinalStats {
  // compute base stat totals before percentage and flat bonuses
  const atkBase = baseStats.atk + wpnBaseAtk
  const hpBase = baseStats.hp
  const defBase = baseStats.def

  // apply percent and flat bonuses to core stats
  const atkFinal = pool.fixedStats.atk ?? (atkBase * (1 + pool.atk.percent / 100) + pool.atk.flat)
  const hpFinal = pool.fixedStats.hp ?? (hpBase * (1 + pool.hp.percent / 100) + pool.hp.flat)
  const defFinal = pool.fixedStats.def ?? (defBase * (1 + pool.def.percent / 100) + pool.def.flat)

  // return the fully assembled final stats object
  return {
    atk: { base: atkBase, final: atkFinal },
    hp: { base: hpBase, final: hpFinal },
    def: { base: defBase, final: defFinal },
    attribute: pool.attribute,
    skillType: pool.skillType,
    negativeEffect: pool.negativeEffect,
    flatDmg: pool.flatDmg,
    amplify: pool.amplify,
    critRate: baseStats.critRate + pool.critRate,
    critDmg: baseStats.critDmg + pool.critDmg,
    energyRegen: baseStats.energyRegen + pool.energyRegen,
    healingBonus: baseStats.healingBonus + pool.healingBonus,
    shieldBonus: pool.shieldBonus,
    dmgBonus: pool.dmgBonus,
    defIgnore: pool.defIgnore,
    defShred: pool.defShred,
    dmgVuln: pool.dmgVuln,
    offTuneBuildupRate: 1 + pool.offTuneBuildupRate,
    tbb: baseStats.tuneBreakBoost + pool.tuneBreakBoost,
    finalDmg: pool.finalDmg,
    finalDmg2: pool.finalDmg2,
    immunities: pool.immunities,
  }
}
