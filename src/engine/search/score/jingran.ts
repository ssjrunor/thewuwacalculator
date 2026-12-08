/*
  Author: Runor Ewhro
  description: shared jingran-specific packed optimizer helpers.
*/

export const JINGRAN_FORTUNE_SHIFT = 3
export const JINGRAN_FORTUNE_MASK = 0x3f
export const JINGRAN_EVERFLOW_BIT = 1 << 9
export const JINGRAN_FIRE_OF_LIFE_BIT = 1 << 10
export const JINGRAN_LIB_LEVEL_SHIFT = 11
export const JINGRAN_LIB_LEVEL_MASK = 0x1f

export const JINGRAN_SOUL_RAID_SKILL_HASH = 8817
export const JINGRAN_STARDOME_SKILL_HASH = 3177

const SOUL_RAID_FIRE_OF_LIFE_VALUES = [
  0.1064, 0.1151, 0.1239, 0.1360, 0.1446,
  0.1546, 0.1685, 0.1823, 0.1964, 0.2110,
  0.2285, 0.2460, 0.2633, 0.2808, 0.2982,
  0.3154, 0.3329, 0.3500, 0.3677, 0.3852,
]

const STARDOME_FIRE_OF_LIFE_VALUES = [
  0.1089,
  0.1179,
  0.1268,
  0.1394,
  0.1484,
  0.1585,
  0.1728,
  0.187,
  0.2014,
  0.2165,
  0.2345,
  0.2524,
  0.27,
  0.2879,
  0.3058,
  0.3236,
  0.3415,
  0.3594,
  0.377,
  0.3949,
]

export function packJingranLibLevel(level: number | null | undefined): number {
  const clamped = Math.max(1, Math.min(20, Math.trunc(Number(level) || 1)))
  return (clamped & JINGRAN_LIB_LEVEL_MASK) << JINGRAN_LIB_LEVEL_SHIFT
}

export function jingranHpSteps(finalHp: number): number {
  // match the authored HP conversion at exact thresholds after combining candidate stats
  return Math.min(50, Math.max(0, Math.floor(finalHp * 0.001 + 1e-12)))
}

export function getJingranFortune(toggles: number): number {
  return (toggles >>> JINGRAN_FORTUNE_SHIFT) & JINGRAN_FORTUNE_MASK
}

export function hasJingranEverflow(toggles: number): boolean {
  return (toggles & JINGRAN_EVERFLOW_BIT) !== 0
}

export function getJingranSkillHash(skillId: number): number {
  return (skillId >>> 18) & 0x3fff
}

function getJingranLibLevel(toggles: number): number {
  const encoded = (toggles >>> JINGRAN_LIB_LEVEL_SHIFT) & JINGRAN_LIB_LEVEL_MASK
  return Math.max(1, Math.min(20, encoded || 1))
}

function getFireOfLifeRate(skillHash: number, level: number): number {
  const index = Math.max(0, Math.min(19, level - 1))
  if (skillHash === JINGRAN_SOUL_RAID_SKILL_HASH) {
    return SOUL_RAID_FIRE_OF_LIFE_VALUES[index]
  }
  if (skillHash === JINGRAN_STARDOME_SKILL_HASH) {
    return STARDOME_FIRE_OF_LIFE_VALUES[index]
  }
  return 0
}

export function calcJingranFireOfLifeMultiplier(
    characterId: number,
    sequence: number,
    skillId: number,
    finalHp: number,
    toggles: number,
): number {
  if (characterId !== 1212 || (toggles & JINGRAN_FIRE_OF_LIFE_BIT) === 0) {
    return 0
  }

  const rate = getFireOfLifeRate(getJingranSkillHash(skillId), getJingranLibLevel(toggles))
  if (rate <= 0) {
    return 0
  }

  const seqBoost = sequence >= 2 ? 1.46 : 1
  return Math.max(0, jingranHpSteps(finalHp) - 25) * rate * seqBoost
}
