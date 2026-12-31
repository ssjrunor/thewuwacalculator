/*
  Author: Runor Ewhro
  description: the Endstate Matrix enhancements a ruleset scores with, as the API serves them: read from the ruleset's
               frozen game data file (data/matrix/catalog.json), and resolved onto a scenario's seats for display.
*/

import type { MatrixSummary, ScenarioSummary } from './api'

// the parts of the game data file (src/data/gameData/matrix/types.ts MatrixDataFile) a summary reads
interface MatrixFileEntry {
  resonatorIds: string[]
  description: string
  passive: { value: { value: number } }
  afterLiberation?: {
    durationSeconds: number
    operation: { type: string; skillType?: string; attribute?: string; value?: { value?: number } }
  }
}

export interface MatrixFile {
  schema: number
  permanent: MatrixFileEntry[]
}

// the path of the file in a ruleset's game data folder (manifest.files.gameData)
export const MATRIX_FILE = 'matrix/catalog.json'

// an entry's after-Liberation bonus: its seconds, its DMG Bonus and the skill type or element it applies to
function liberationOf(after: MatrixFileEntry['afterLiberation']): MatrixSummary['liberation'] {
  if (!after) return null
  const { operation } = after
  return {
    seconds: after.durationSeconds,
    dmgBonus: operation.value?.value ?? 0,
    scope: operation.type === 'add_skilltype_mod' && operation.skillType ? { skillType: operation.skillType }
      : operation.type === 'add_attribute_mod' && operation.attribute ? { element: operation.attribute } : null,
  }
}

// each enhanced resonator's summary, by resonator id
export function matrixSummaries(file: MatrixFile): Record<string, MatrixSummary> {
  if (file.schema !== 1) throw new Error(`unsupported Matrix file schema ${file.schema}`)
  const out: Record<string, MatrixSummary> = {}
  for (const entry of file.permanent) {
    const summary: MatrixSummary = { description: entry.description, totalDmg: entry.passive.value.value,
      liberation: liberationOf(entry.afterLiberation) }
    for (const id of entry.resonatorIds) out[id] = summary
  }
  return out
}

export interface MatrixSeat {
  resonatorId: string
  // the seat's place in the team, as in ScenarioSummary.members
  slot: number
  // the board's own resonator
  scored: boolean
  matrix: MatrixSummary
}

// one effect an enhancement applied in a scenario, and the team members it reached (the scored resonator first)
export interface MatrixEffect {
  // `totalDmg`: the carrier's own damage only. `liberation`: every member, for `seconds` after the carrier's Liberation
  kind: 'totalDmg' | 'liberation'
  value: number
  seconds?: number
  scope?: NonNullable<MatrixSummary['liberation']>['scope']
  to: string[]
}

export interface MatrixApplied {
  carrier: string
  matrix: MatrixSummary
  effects: MatrixEffect[]
}

// what each carrier's enhancement applied in a scenario, and to whom, in seat order
export function matrixApplied(scenario: Pick<ScenarioSummary, 'resonatorId' | 'members'>,
  table: Readonly<Record<string, MatrixSummary>> | null | undefined): MatrixApplied[] {
  const team = [scenario.resonatorId, ...scenario.members.filter((id) => id !== scenario.resonatorId)]
  return matrixSeats(scenario, table).map(({ resonatorId, matrix }) => {
    const effects: MatrixEffect[] = [{ kind: 'totalDmg', value: matrix.totalDmg, to: [resonatorId] }]
    if (matrix.liberation) {
      effects.push({ kind: 'liberation', value: matrix.liberation.dmgBonus, seconds: matrix.liberation.seconds,
        scope: matrix.liberation.scope, to: team })
    }
    return { carrier: resonatorId, matrix, effects }
  })
}

// the seats of a scenario that carry an Endstate Matrix enhancement, in seat order. a ruleset without the file has an
// empty table, and its scenarios have none
export function matrixSeats(scenario: Pick<ScenarioSummary, 'resonatorId' | 'members'>,
  table: Readonly<Record<string, MatrixSummary>> | null | undefined): MatrixSeat[] {
  if (!table) return []
  return scenario.members.flatMap((resonatorId, slot) => {
    const matrix = table[resonatorId]
    return matrix ? [{ resonatorId, slot, scored: resonatorId === scenario.resonatorId, matrix }] : []
  })
}
