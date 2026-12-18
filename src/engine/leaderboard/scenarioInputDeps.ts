/*
  Author: Runor Ewhro
  description: the game data read by buildScenarioInput: the echo catalog, the second main stat by cost, and a team's
               scoring enemy. scenarioInputDeps reads the bound game data (initGameData first), and catalogDeps takes
               any echo catalog, for node tools without bound game data.
*/

import { listEchoes } from '@/data/catalog/echoCatalogService'
import { ECHO_SIDE_STATS } from '@/data/gameData/catalog/echoStats'
import { makeEvaluationEnemy } from '@/engine/evaluation/evaluationAssumptions'
import { getTuneStrainMaxForMembers } from '@/engine/gameData/tuneStrain'
import type { ScenarioInputDeps } from './scenarioInput'

// the catalog half of the deps, from an echo catalog's entries
export function catalogDeps(echoes: ReadonlyArray<{ id: string | number; cost: number; sets: readonly number[] }>)
  : Pick<ScenarioInputDeps, 'echoes' | 'secondaryByCost'> {
  return {
    echoes: echoes.map((echo) => ({ id: String(echo.id), cost: echo.cost, sets: [...echo.sets] })),
    secondaryByCost: Object.fromEntries(Object.entries(ECHO_SIDE_STATS)
      .map(([cost, stat]) => [Number(cost), { key: stat.key, value: stat.value }])),
  }
}

export function scenarioInputDeps(): ScenarioInputDeps {
  return {
    ...catalogDeps(listEchoes()),
    enemyFor: (resonatorIds) => makeEvaluationEnemy(getTuneStrainMaxForMembers(resonatorIds)),
  }
}
