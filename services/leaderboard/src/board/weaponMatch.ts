/*
  Author: Runor Ewhro
  description: which board weapons a build is ranked on. a build ranks on the
               weapon its card shows when the board scores that weapon. a
               weapon the board does not score ranks on the board weapons whose
               stat matches its own: the same stat at the same max level value
               first, else the same stat. with no match, or no weapon read,
               the build ranks on every weapon. its best cell among those
               weapons is its board score.
*/

// a catalog weapon's stat at max level, as the ruleset's game data has it (data/weapons/catalog.json)
export interface WeaponStat {
  id: string
  statKey: string
  statValue: number
}

// off-board weapon id to the board weapons it ranks on; weapons with no match are left out
export type WeaponMatch = Record<string, number[]>

// catalog values are copied from one source, so equal stats are equal numbers; this only absorbs float noise
const SAME_VALUE = 1e-9

// the board weapons each catalog weapon off the board ranks on: same stat and value, else same stat
export function matchWeapons(catalog: readonly WeaponStat[], boardWeapons: Iterable<number>): WeaponMatch {
  const byId = new Map(catalog.map((weapon) => [Number(weapon.id), weapon]))
  const board = [...new Set(boardWeapons)].sort((a, b) => a - b).flatMap((id) => {
    const weapon = byId.get(id)
    return weapon ? [{ id, statKey: weapon.statKey, statValue: weapon.statValue }] : []
  })
  const onBoard = new Set(board.map((weapon) => weapon.id))
  const match: WeaponMatch = {}
  for (const weapon of catalog) {
    if (onBoard.has(Number(weapon.id)) || typeof weapon.statKey !== 'string' || !Number.isFinite(weapon.statValue)) continue
    const sameStat = board.filter((candidate) => candidate.statKey === weapon.statKey)
    const sameValue = sameStat.filter((candidate) => Math.abs(candidate.statValue - weapon.statValue) <= SAME_VALUE)
    const picked = sameValue.length ? sameValue : sameStat
    if (picked.length) match[String(Number(weapon.id))] = picked.map((candidate) => candidate.id)
  }
  return match
}

// the board weapons a build with this card weapon ranks on, or null for every weapon: no weapon read, a weapon with
// no matching stat, or a board whose match is not known yet
export function rankedWeapons(boardWeapons: ReadonlyMap<number, unknown>, match: WeaponMatch | null,
  cardWeapon: string | null): ReadonlySet<number> | null {
  if (cardWeapon == null || cardWeapon === '') return null
  const id = Number(cardWeapon)
  if (boardWeapons.has(id)) return new Set([id])
  const matched = match?.[String(id)]
  return matched?.length ? new Set(matched) : null
}

// a build's board cell: its best scored cell on the weapons it ranks on, by `better`. when none of those weapons
// scored, its best cell on any weapon, so a build that scored somewhere is always ranked
export function pickRanked<T extends { cell: number }>(candidates: Iterable<T>, weaponOf: (cell: number) => number,
  allowed: ReadonlySet<number> | null, better: (a: T, b: T) => boolean): T | null {
  let ranked: T | null = null
  let any: T | null = null
  for (const candidate of candidates) {
    if (!any || better(candidate, any)) any = candidate
    if (allowed && !allowed.has(weaponOf(candidate.cell))) continue
    if (!ranked || better(candidate, ranked)) ranked = candidate
  }
  return ranked ?? any
}

// parses the weapon catalog of a ruleset package down to the fields matching needs
export function weaponStatsOf(catalog: unknown): WeaponStat[] {
  if (!Array.isArray(catalog)) throw new Error('weapon catalog: not a list')
  return catalog.flatMap((entry): WeaponStat[] => {
    const { id, statKey, statValue } = (entry ?? {}) as Record<string, unknown>
    return (typeof id === 'string' || typeof id === 'number') && typeof statKey === 'string' && typeof statValue === 'number'
      ? [{ id: String(id), statKey, statValue }] : []
  })
}
