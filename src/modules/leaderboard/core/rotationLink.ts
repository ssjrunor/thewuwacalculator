/*
  Author: Runor Ewhro
  description: a scenario's team rotation link, on Phrololab or I.R.I.S., from its generated hash.
*/

import { scenarioKey } from '@/domain/leaderboard/ruleset'
import hashes from '@/data/leaderboard/teamRotations.generated.json'

const HASHES: Record<string, string> = hashes

// `weaponId` reads the same team with another of the scored resonator's weapons; null for a team the site does not
// list
export function rotationUrl(scenarioId: string, weaponId?: string | null): string | null {
  const key = scenarioKey(scenarioId)
  const hash = HASHES[weaponId ? `${key.slice(0, key.lastIndexOf(':'))}:${weaponId}` : key] ?? HASHES[key]
  if (!hash) return null
  const encounter = /^iris:(\d+)$/.exec(hash)
  return encounter
    ? `https://iriscalcs.moe/encounters/${encounter[1]}?tab=rotation&variant=standardized`
    : `https://phrololab.com/team#${hash}`
}

// the name of the site a rotation link opens
export function rotationSource(url: string): string {
  return url.startsWith('https://iriscalcs.moe/') ? 'I.R.I.S.' : 'Phrololab'
}
