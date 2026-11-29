/*
  Author: Runor Ewhro
  description: shared resonator policy for how scoring surfaces treat energy
               regen: a utility requirement, a damage stat, or a dead substat.
*/

/** kits where energy regen is a dead substat: no requirement, no damage. */
export const ER_IGNORED_IDS = ['1109', '1608'] as const

/** kits that turn energy regen into damage (Brant, Mornye, Sigrika,
    Shorekeeper, Suisui, Lily, Lucielle), so it is scored like any damage stat. */
export const ER_DAMAGE_IDS = ['1206', '1209', '1412', '1505', '1110', '1512', '1513'] as const

const ER_IGNORED = new Set<string>(ER_IGNORED_IDS)
const ER_DAMAGE = new Set<string>(ER_DAMAGE_IDS)

/**
 * utility: excluded from earned points and the possible total.
 * damage: earns points and counts toward the possible total like any stat.
 * dead: earns nothing but still counts toward the possible total.
 */
export type ErScoreMode = 'utility' | 'damage' | 'dead'

export function ignoresEr(resonatorId: string): boolean {
  return ER_IGNORED.has(resonatorId)
}

export function erScoreMode(resonatorId: string): ErScoreMode {
  if (ER_IGNORED.has(resonatorId)) return 'dead'
  if (ER_DAMAGE.has(resonatorId)) return 'damage'
  return 'utility'
}
