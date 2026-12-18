/*
  Author: Runor Ewhro
  description: the fixed colour of each skill type in rotation breakdowns.
*/

import type { SkillTypeKey } from '@/domain/entities/stats'
import { ROTATION_CHART_COLORS as C } from '@/modules/simulation/api/damagePresentation'

const BY_TYPE: Partial<Record<SkillTypeKey | 'feature', string>> = {
  basicAtk: C[0], resonanceLiberation: C[1], resonanceSkill: C[2], introSkill: C[3], outroSkill: C[4],
  echoSkill: C[5], heavyAtk: C[6], coord: C[7], tuneRupture: C[8],
}

export const skillTypeColor = (key: string): string => BY_TYPE[key as SkillTypeKey] ?? C[9]
