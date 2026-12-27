/*
  Author: Runor Ewhro
  description: the page that shows a scenario's team rotation on Phrololab, from its generated hash.
*/

import { scenarioKey } from '@/domain/leaderboard/ruleset'
import hashes from '@/data/leaderboard/teamRotations.generated.json'

const HASHES: Record<string, string> = hashes

// `weaponId` reads the same team with another of the scored resonator's weapons; null for a team the site does not
// list
export function rotationUrl(scenarioId: string, weaponId?: string | null): string | null {
  const key = scenarioKey(scenarioId)
  const hash = HASHES[weaponId ? `${key.slice(0, key.lastIndexOf(':'))}:${weaponId}` : key] ?? HASHES[key]
  return hash ? `https://phrololab.com/team#${hash}` : null
}
