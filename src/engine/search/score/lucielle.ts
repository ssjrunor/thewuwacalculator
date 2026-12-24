/*
  Author: Runor Ewhro
  description: encodes Lucielle's Energy Regen conversions as per-skill toggles and resolves their stat bonuses.
*/

import type { ResRuntime } from '@/domain/entities/runtime'

// toggle bits: Liberation, the S5 Wave Chaser skills, the Heartforge count in bits 2-3, and the S2 Ambush
export const LUCIELLE_LIBERATION_BIT = 1
export const LUCIELLE_WAVE_CHASER_BIT = 1 << 1
export const LUCIELLE_HEARTFORGE_SHIFT = 2
export const LUCIELLE_AMBUSH_BIT = 1 << 4

// the toggles of one Lucielle skill; Heartforge Synchrony and Pursuit count only with Reel In Ready, from the team
// controls or from Lucielle's own while `isActive`
export function lucielleErToggles(runtime: ResRuntime, skillId: string, isActive: boolean): number {
  const sequence = runtime.base.sequence
  let toggles = skillId === '1513301' ? LUCIELLE_LIBERATION_BIT : 0
  if (sequence >= 5 && ['1513701', '1513702', '1513703'].includes(skillId)) {
    toggles |= LUCIELLE_WAVE_CHASER_BIT
  }

  const controls = runtime.state.controls
  if (controls['resonator:1513:reel_in_ready:active']) {
    const synchrony = controls['resonator:1513:team_synchrony:active']
      || (isActive && controls['resonator:1513:heartforge_synchrony:active'])
    const pursuit = (sequence >= 1 && controls['resonator:1513:team_pursuit:active'])
      || (isActive && controls['resonator:1513:heartforge_pursuit:active'])
    toggles |= (Number(Boolean(synchrony)) + Number(Boolean(pursuit))) << LUCIELLE_HEARTFORGE_SHIFT
    if (sequence >= 2 && isActive && controls['resonator:1513:heartforge_ambush:active']) {
      toggles |= LUCIELLE_AMBUSH_BIT
    }
  }
  return toggles
}

// bonuses per point of Energy Regen above 100%, up to 160 points: ATK% per Heartforge, Crit Rate on Liberation or
// Wave Chaser hits, Crit DMG with Ambush and on Liberation at S6, and DMG Bonus on Liberation or Wave Chaser hits
export function lucielleErBonuses(er: number, toggles: number, sequence: number) {
  const excess = Math.min(160, Math.max(0, er - 100))
  const liberation = (toggles & LUCIELLE_LIBERATION_BIT) !== 0
  const wave = (toggles & LUCIELLE_WAVE_CHASER_BIT) !== 0
  const ambush = (toggles & LUCIELLE_AMBUSH_BIT) !== 0
  const heartforge = (toggles >>> LUCIELLE_HEARTFORGE_SHIFT) & 3
  return {
    atkPct: excess * heartforge * 0.125,
    critRate: liberation || wave ? excess * 0.5 : 0,
    critDmg: excess * ((ambush ? 0.25 : 0) + (liberation && sequence >= 6 ? 3.125 : 0)),
    dmgBonus: excess * (liberation ? 0.75 : wave ? 0.25 : 0),
  }
}
