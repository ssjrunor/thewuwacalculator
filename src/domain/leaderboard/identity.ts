/*
  Author: Runor Ewhro
  description: the ids a resonator goes by on the leaderboard. a board is stored
               under one id, and a rover's two gender forms share the male
               form's. a build shows the form on its card; a rover that is no
               particular build (a board, a teammate) is shown by a shared id
               ("rover-aero"), which names neither form.
*/

import { ROVER_PAIRS, roverPairFor } from '@/domain/entities/roverGender'
import { canonicalResonatorId } from '@/domain/rotationActions/identities'

export { canonicalResonatorId, resonatorForms } from '@/domain/rotationActions/identities'

const PAIR_BY_SHARED = new Map<string, (typeof ROVER_PAIRS)[number]>(ROVER_PAIRS.map((pair) => [`rover-${pair.attribute}`, pair]))

// the id a resonator is shown by when no build picks its form: a rover's shared id, any other resonator's own
export function sharedResonatorId(id: string): string {
  const pair = roverPairFor(id)
  return pair ? `rover-${pair.attribute}` : id
}

export const isSharedRover = (id: string): boolean => PAIR_BY_SHARED.has(id)

// the id a board is stored under, from any id that names its resonator
export const boardIdOf = (id: string): string => PAIR_BY_SHARED.get(id)?.male ?? canonicalResonatorId(id)
