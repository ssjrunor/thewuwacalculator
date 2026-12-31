/*
  Author: Runor Ewhro
  description: the rotation formula modifiers and their destination stat cells, shared by the detailed and portable
               executors.
*/

import type { SkillDef } from '@/domain/entities/stats'
import type { RotFormulaStatKey } from '@/domain/gameData/rotationFormulaStats'
import { getNegFfctCm } from '@/engine/gameData/negativeEffects'
import { finalAttributeCell, finalCoreCell, finalSkillTypeCell, finalTopCell } from './numericLayout'

// the detailed and portable executors use different arithmetic with the same destination cells
export const rotationCoreModifiers = (['atk', 'hp', 'def'] as const).map(stat => ({
  base: finalCoreCell(stat, 'base'),
  destination: finalCoreCell(stat, 'final'),
  percent: `${stat}Percent` as const,
  flat: `${stat}Flat` as const,
}))

const topModifiers = ['energyRegen', 'healingBonus', 'shieldBonus', 'dmgVuln', 'tuneBreakBoost', 'finalDmg', 'finalDmg2', 'flatDmg'] as const
export const rotationGlobalModifiers: readonly (readonly [number, RotFormulaStatKey])[] = [
  ...topModifiers.map(key => [finalTopCell(key), key] as const),
  [finalTopCell('amplify'), 'dmgAmp'],
  [finalAttributeCell('all', 'resIgnore'), 'resIgnore'],
]

export function forEachRotationSkillModifier(skill: Pick<SkillDef, 'archetype' | 'skillType'>,
  add: (destination: number, key: RotFormulaStatKey) => void): void {
  const { archetype } = skill
  if (archetype === 'skillDamage') {
    add(finalTopCell('critRate'), 'critRate')
    add(finalTopCell('critDmg'), 'critDmg')
    add(finalTopCell('dmgBonus'), 'dmgBonus')
  } else if (archetype === 'tuneRupture' || archetype === 'hack') {
    add(finalSkillTypeCell(archetype, 'dmgBonus'), 'dmgBonus')
  } else if (getNegFfctCm(archetype)) {
    add(finalTopCell('defShred'), 'defIgnore')
    for (const type of new Set(skill.skillType)) {
      if (type !== 'all') add(finalSkillTypeCell(type, 'dmgBonus'), 'dmgBonus')
    }
    return
  }
  add(finalTopCell('defIgnore'), 'defIgnore')
}
