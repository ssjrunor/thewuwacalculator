/*
  Author: Runor Ewhro
  description: reads the fixed teammate builds (scripts/leaderboard/data/teammate-builds.json): a resonator's stat
               layouts, and outfits (sets, main echo) on them for team slots (`<team>:<seat>`). teammateEchoes
               resolves a build to its echoes.
*/

import type { EchoInstance } from '@/domain/entities/runtime'
import type { ScenarioInputDeps } from './scenarioInput'

export type StatKey = string

export interface TeammateEcho {
  cost: number
  main: [StatKey, number]
  substats: Record<StatKey, number>
}

export interface TeammateOutfit {
  sets: Array<[number, number]>
  mainEcho: string
  // index of the echo that is the main echo
  mainSlot: number
  teams: string[]
}

export interface TeammateLayout {
  weapon: string
  rank: number
  sequence: number
  echoes: TeammateEcho[]
  outfits: TeammateOutfit[]
}

export interface TeammateBuildsFile {
  schema: 1
  source: string
  resonators: Record<string, { builds: TeammateLayout[] }>
}

export interface ResolvedTeammate {
  resonatorId: string
  weapon: { id: string; rank: number }
  sequence: number
  sets: Array<{ id: number; pieces: number }>
  mainEchoId: string
  echoes: Array<TeammateEcho & { mainEcho: boolean }>
}

export const teamSlotKey = (teamId: string, seat: number): string => `${teamId}:${seat}`

// every team slot to its resonator, layout and outfit; throws on a slot listed twice
export function indexTeammateBuilds(file: TeammateBuildsFile): Map<string, ResolvedTeammate> {
  const index = new Map<string, ResolvedTeammate>()
  for (const [resonatorId, entry] of Object.entries(file.resonators)) {
    for (const layout of entry.builds) {
      for (const outfit of layout.outfits) {
        const resolved: ResolvedTeammate = {
          resonatorId,
          weapon: { id: layout.weapon, rank: layout.rank },
          sequence: layout.sequence,
          sets: outfit.sets.map(([id, pieces]) => ({ id, pieces })),
          mainEchoId: outfit.mainEcho,
          echoes: layout.echoes.map((echo, slot) => ({ ...echo, mainEcho: slot === outfit.mainSlot })),
        }
        for (const team of outfit.teams) {
          if (index.has(team)) throw new Error(`Team slot ${team} has two teammate builds`)
          index.set(team, resolved)
        }
      }
    }
  }
  return index
}

// a teammate's echoes as runtime echoes: the build's stats, main echo and set counts, filled up with the first
// catalog echo of each cost and set
export function teammateEchoes(
  teammate: ResolvedTeammate,
  teamSlot: string,
  deps: Pick<ScenarioInputDeps, 'echoes' | 'secondaryByCost'>,
  omissions?: Array<{ code: string; [key: string]: unknown }>,
): EchoInstance[] {
  const remaining = teammate.sets.map((set) => ({ ...set }))
  const used = new Set<string>()
  // reserve the required main Echo first, then allocate higher-cost slots while enforcing unique Echo identities
  const order = teammate.echoes.map((echo, index) => ({ echo, index }))
    .sort((a, b) => Number(b.echo.mainEcho) - Number(a.echo.mainEcho) || b.echo.cost - a.echo.cost)
  const picked = new Map<number, { id: string; set: number }>()

  for (const { echo, index } of order) {
    let found: { id: string; set: number } | null = null
    for (const set of remaining.filter((entry) => entry.pieces > 0)) {
      const candidate = deps.echoes.find((entry) => entry.cost === echo.cost && entry.sets.includes(set.id) &&
        !used.has(entry.id) && (!echo.mainEcho || entry.id === teammate.mainEchoId))
      if (candidate) {
        found = { id: candidate.id, set: set.id }
        set.pieces -= 1
        break
      }
    }
    // pieces past the set plan (e.g. 3+2 plus a fifth echo) can be any echo of the cost
    if (!found) {
      const candidate = deps.echoes.find((entry) => entry.cost === echo.cost && !used.has(entry.id) &&
        (!echo.mainEcho || entry.id === teammate.mainEchoId))
      if (candidate) found = { id: candidate.id, set: candidate.sets[0] }
    }
    if (!found && omissions) {
      const set = remaining.find(entry => entry.pieces > 0)
      found = { id: echo.mainEcho ? teammate.mainEchoId : `missing:${teamSlot}:${index}`, set: set?.id ?? teammate.sets[0]?.id ?? 0 }
      if (set) set.pieces--
      omissions.push({ code: 'missing-teammate-echo-identity', teamSlot, slot: index, sourceId: found.id })
    }
    if (!found) throw new Error(`${teamSlot}: no ${echo.cost}-cost echo for slot ${index}`)
    used.add(found.id)
    picked.set(index, found)
  }

  return teammate.echoes.map((echo, index) => {
    const secondary = deps.secondaryByCost[echo.cost]
    if (!secondary && !omissions) throw new Error(`No second main stat for cost ${echo.cost}`)
    if (!secondary) omissions!.push({ code: 'missing-teammate-secondary-stat', teamSlot, cost: echo.cost })
    const { id, set } = picked.get(index)!
    return {
      uid: `team:${teamSlot}:${index}`,
      id,
      set,
      mainEcho: echo.mainEcho,
      mainStats: {
        primary: { key: echo.main[0], value: echo.main[1] },
        secondary: secondary ? { ...secondary } : { key: 'atkFlat', value: 0 },
      },
      substats: { ...echo.substats },
    }
  })
}
