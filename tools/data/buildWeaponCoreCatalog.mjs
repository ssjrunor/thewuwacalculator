/*
  Author: Runor Ewhro
  description: compacts the weapon catalog: each weapon's stats by level as one flat list, without its passive's text.
*/

export function weaponCoreCatalog(weapons) {
  const levels = Object.keys(weapons[0]?.statsByLevel ?? {}).map(Number)
  const compact = weapons.map(({ statsByLevel, passive, ...metadata }) => ({
    ...metadata,
    passiveName: passive.name,
    values: levels.flatMap((level) => {
      const row = statsByLevel[level]
      if (!row) throw new Error(`Missing weapon level ${level} for ${metadata.id}`)
      return [row.atk, row.secondaryStatValue]
    }),
  }))
  return { levels, weapons: compact }
}
