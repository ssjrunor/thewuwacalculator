/*
  Author: Runor Ewhro
  description: draws samples of stored scores for a scorer check, covering the echoes and sets of the board's builds
               without the gear a check excludes.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'

// builds considered per board: enough to include its common gear combinations
export const SAMPLE_POOL = 400

export type SampleCover = 'board' | 'scenario'

export interface SampleDraw {
  // samples per cell where the board has that many
  per: number
  // maximum samples per cell, which can leave tokens uncovered
  max: number
  // the set of gear the samples cover: the gear of all the board's cells together, or of each cell
  cover: SampleCover
  // gear whose data the rollout changed; builds wearing any of it are excluded
  avoid: { echoes: ReadonlySet<string>; sets: ReadonlySet<number> }
}

export interface SampleCandidate { local: number; tokens: string[]; snap: Uint8Array }

// the gear tokens of a build that scoring code can branch on: its sequence, its main echo and each set's piece count
export function sampleTokens(snapshot: Pick<BuildSnapshot, 'resonator' | 'echoes'>): string[] {
  const pieces = new Map<number, number>()
  for (const echo of snapshot.echoes) if (echo.set != null) pieces.set(Number(echo.set), (pieces.get(Number(echo.set)) ?? 0) + 1)
  const main = snapshot.echoes.find((echo) => echo.mainEcho)
  return [`seq:${snapshot.resonator.sequence}`, `main:${main?.id ?? 'none'}`, ...[...pieces].map(([set, count]) => `set:${set}:${count}`)]
}

// the fewest candidates (greedy) that together cover every token, then more in order up to `per`, at most `max`; ties
// go to the earlier candidate
export function coverPick<T extends { tokens: readonly string[] }>(candidates: readonly T[], per: number, max: number): T[] {
  const left = new Set(candidates.flatMap((candidate) => candidate.tokens))
  const picked = new Set<number>()
  while (left.size && picked.size < max) {
    let best = -1, gain = 0
    candidates.forEach((candidate, index) => {
      if (picked.has(index)) return
      let covers = 0
      for (const token of candidate.tokens) if (left.has(token)) covers += 1
      if (covers > gain) { best = index; gain = covers }
    })
    if (best < 0) break
    picked.add(best)
    for (const token of candidates[best]!.tokens) left.delete(token)
  }
  for (let index = 0; index < candidates.length && picked.size < Math.min(per, max); index += 1) picked.add(index)
  return [...picked].sort((a, b) => a - b).map((index) => candidates[index]!)
}

// `per` candidates for each pool (one a cell), which together cover every token: each pick covers the most tokens not
// yet met, and the count restarts once all are met, which spreads the gear over the cells; ties go to the least drawn
// build. a pool with uncovered tokens takes more, up to `max`
export function spreadPick<T extends { local: number; tokens: readonly string[] }>(pools: ReadonlyArray<readonly T[]>, per: number, max: number): T[][] {
  const all = new Set(pools.flatMap((pool) => pool.flatMap((candidate) => candidate.tokens)))
  const unmet = new Set(all)
  let round = new Set(all)
  const drawn = new Map<number, number>()
  const picks = pools.map(() => new Set<T>())
  const gainOf = (candidate: T, wanted: ReadonlySet<string>) => candidate.tokens.reduce((sum, token) => sum + (wanted.has(token) ? 1 : 0), 0)
  const take = (index: number, candidate: T) => {
    picks[index]!.add(candidate)
    drawn.set(candidate.local, (drawn.get(candidate.local) ?? 0) + 1)
    for (const token of candidate.tokens) { unmet.delete(token); round.delete(token) }
    if (!round.size) round = new Set(all)
  }
  const best = (index: number, wanted: ReadonlySet<string>) => {
    let found: { candidate: T; gain: number; uses: number } | null = null
    for (const candidate of pools[index]!) {
      if (picks[index]!.has(candidate)) continue
      const gain = gainOf(candidate, wanted), uses = drawn.get(candidate.local) ?? 0
      if (!found || gain > found.gain || (gain === found.gain && uses < found.uses)) found = { candidate, gain, uses }
    }
    return found
  }
  for (let turn = 0; turn < Math.min(per, max); turn += 1) {
    pools.forEach((_, index) => {
      const found = best(index, round)
      if (found) take(index, found.candidate)
    })
  }
  while (unmet.size) {
    let next: { index: number; candidate: T; gain: number } | null = null
    pools.forEach((_, index) => {
      const found = picks[index]!.size < max ? best(index, unmet) : null
      if (!found?.gain) return
      if (!next || found.gain > next.gain || (found.gain === next.gain && picks[index]!.size < picks[next.index]!.size)) next = { index, ...found }
    })
    if (!next) break
    const { index, candidate } = next as { index: number; candidate: T }
    take(index, candidate)
  }
  return picks.map((picked) => [...picked])
}
