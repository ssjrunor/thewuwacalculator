/*
  Author: Runor Ewhro
  description: a build's detail object, one per build and ruleset (leaderboard/shared/r2.ts detailKey), with each cell's inputs,
               reads and breakdown. the scorer returns the detail, the board stages and writes it, and build pages
               read it.
*/

import type { ScoredContribution } from '@lb/contract/api'
import type { ScenarioInput } from '@lb/contract/scenarioInput'
import type { ErRepair } from '@lb/scoring'

export interface CellDetail {
  contribution: ScoredContribution | null
  // the exact team input the cell ran: the scored seat with its teammates and enemy
  input: ScenarioInput | null
  anchors: { baselineDamage: number; benchDamage: number; perfectDamage: number } | null
  // the units the score read, compared by a rollout for reuse (reuse.ts)
  deps: { reads: string[]; energyRegen: number | null; anchorKey: string | null; anchorSource: string | null; erRepair?: ErRepair
    // the in-fight energy regen of the submitted build, when the requirement check measured it (read by reuse.ts)
    fightEnergyRegen?: number } | null
  // the generated rotation's hash
  program: string | null
  // the version of `program`'s hash (PROGRAM_HASH_V); absent means 1, whose hash includes its ruleset and matches no
  // other ruleset's
  programV?: number
  // the full reason a cell is not ok
  detail?: unknown
  // scored lean: `contribution` and the input's peaks are absent until a fill
  lean?: true
}

export interface DetailObject {
  v: 1
  rulesetId: string
  buildId: string
  gen: number
  // by scenario key ('<resonator>:<team>:<weapon>')
  cells: Record<string, CellDetail>
}
