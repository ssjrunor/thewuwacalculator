/*
  Author: Runor Ewhro
  description: the build comparison's columns for one scenario: the build, its 0% build (no echoes), and its 100% and
               200% builds. stats come from the scenario's own input with the scored seat's echoes swapped, the same
               reading the scorer gives benchmark stats; damage comes from GET /builds/:id/cells/:scenarioId/compare.
*/

import type { BuildStats, CellCompareResponse, CompareCard } from '@/domain/leaderboard/api'
import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import { scoredMember, type ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { EchoInstance } from '@/domain/entities/runtime'
import { ensureResonatorData } from '@/data/gameData/index'
import { getEchoById } from '@/data/catalog/echoCatalogService'
import { getSntSetClr, getSntSetNam } from '@/data/gameData/catalog/sonataSets'
import { scenarioBuildStats } from '@/engine/leaderboard/buildStats'
import { snapshotEchoes } from '@/engine/leaderboard/scenarioInput'
import { buildSonataPlan } from '@/modules/simulation/api/buildPresentation'

export type CompareKey = 'build' | 'baseline' | 'bench' | 'perfect'

export interface CompareGear {
  // `ink`: the main echo's sonata colour
  main: { id: string; name: string; icon: string | null; ink: string | null } | null
  sets: Array<{ id: number; pieces: number; name: string; icon: string | null }>
  // each echo's main stat and sonata colour: the main echo first, then the rest grouped by set in the order they appear
  slots: Array<{ key: string; ink: string | null }>
}

export interface CompareColumn {
  stats: BuildStats | null
  // personal and team damage per rotation loop
  dpr: number | null
  team: number | null
  // null for the 0% build, which wears no echoes
  gear: CompareGear | null
}

export type CompareColumns = Record<CompareKey, CompareColumn>

const NO_ECHOES: Array<EchoInstance | null> = [null, null, null, null, null]

function gearOf(echoes: Array<EchoInstance | null>): CompareGear | null {
  const worn = echoes.filter((echo): echo is EchoInstance => !!echo)
  if (!worn.length) return null
  const lead = worn.find((echo) => echo.mainEcho) ?? null
  const def = lead ? getEchoById(lead.id) : null
  const order = lead ? [lead] : []
  const rest = worn.filter((echo) => echo !== lead)
  const sets = [...new Set([...order, ...rest].map((echo) => echo.set))]
  for (const set of sets) order.push(...rest.filter((echo) => echo.set === set))
  return {
    main: lead ? { id: lead.id, name: def?.name ?? lead.id, icon: def?.icon ?? null, ink: getSntSetClr(lead.set) } : null,
    sets: buildSonataPlan(worn).map((entry) => ({ id: entry.id, pieces: entry.count, name: getSntSetNam(entry.id), icon: entry.icon })),
    slots: order.map((echo) => ({ key: echo.mainStats.primary.key, ink: getSntSetClr(echo.set) })),
  }
}

// the scenario's input with the scored seat wearing `echoes`
const wearing = (input: ScenarioInput, echoes: Array<EchoInstance | null>): ScenarioInput =>
  ({ ...input, members: input.members.map((member, slot) => slot === input.scoredSlot ? { ...member, echoes } : member) })

const statsOf = (input: ScenarioInput): BuildStats | null => {
  try {
    return scenarioBuildStats(input)
  } catch {
    return null
  }
}

const cardEchoes = (card: CompareCard) => snapshotEchoes({ echoes: card.echoes } as BuildSnapshot)

// `own`: the build's DPR and team damage in this scenario (its cell); `reply` is undefined while it is built
export async function compareColumns(input: ScenarioInput, own: { dpr: number | null; team: number | null },
  reply: CellCompareResponse | undefined): Promise<CompareColumns> {
  const scored = scoredMember(input)
  if (!scored) throw new Error(`${input.scenarioId}: no scored seat`)
  await ensureResonatorData([...new Set(input.members.map((member) => member.resonatorId))])
  const reference = (card: CompareCard | null | undefined): CompareColumn => {
    if (!card) return { stats: null, dpr: null, team: null, gear: null }
    const echoes = cardEchoes(card)
    return { stats: card.stats ?? statsOf(wearing(input, echoes)), dpr: card.dpr, team: card.team, gear: gearOf(echoes) }
  }
  return {
    build: { stats: statsOf(input), dpr: own.dpr, team: reply?.team ?? own.team, gear: gearOf(scored.echoes) },
    baseline: { stats: statsOf(wearing(input, NO_ECHOES)), dpr: reply?.baseline?.dpr ?? null, team: reply?.baseline?.team ?? null, gear: null },
    bench: reference(reply?.bench),
    perfect: reference(reply?.perfect),
  }
}
