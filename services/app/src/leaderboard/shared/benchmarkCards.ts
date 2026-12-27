/*
  Author: Runor Ewhro
  description: a scenario's 100% and 200% benchmark cards from the ruleset's benchmark file in LB_DATA: the anchor
               state a cell's anchors name, and a card's echoes as a snapshot wears them. read by the scorer, which
               scores the cards, and by the API, which shows their gear in the build comparison.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'
import { scenarioParts, type BenchmarkState, type ScenarioBenchmarksFile } from '@lb/contract/ruleset'
import { benchmarksKey } from './r2.ts'

// anchors are written once from the generator's numbers and stored unchanged, so a state matches to rounding at most
export const sameAnchor = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

// the scenario's benchmark file, or null when the ruleset has none for it. `key`: <resonator>:<team>:<weapon>
export async function benchmarkFile(data: R2Bucket, rid: string, key: string): Promise<ScenarioBenchmarksFile | null> {
  const { resonatorId, teamId, weaponId } = scenarioParts(key)
  const object = await data.get(benchmarksKey(rid, `${resonatorId}/${teamId}-${weaponId}.json`))
  return object ? object.json<ScenarioBenchmarksFile>() : null
}

// the sequence's states, and the one with the cell's anchors
export function benchmarkState(file: ScenarioBenchmarksFile, seq: number, bench: number, perfect: number)
  : { states: BenchmarkState[]; state: BenchmarkState } | null {
  const states = file.sequences[String(seq)]
  const state = states?.find(([, b, p]) => sameAnchor(b, bench) && sameAnchor(p, perfect))
  return states && state ? { states, state } : null
}

// a card's echoes in snapshot form
export const cardEchoes = (file: ScenarioBenchmarksFile, card: number): BuildSnapshot['echoes'] => file.cards[card]!.map((at, slot) => {
  const [id, set, mainEcho, primaryKey, primaryValue, secondaryKey, secondaryValue, substats] = file.echoes[at]!
  return { slot, id, set, mainEcho: mainEcho === 1, main: { primary: { key: primaryKey, value: primaryValue },
    secondary: { key: secondaryKey, value: secondaryValue } }, substats: { ...substats } }
}) as BuildSnapshot['echoes']
