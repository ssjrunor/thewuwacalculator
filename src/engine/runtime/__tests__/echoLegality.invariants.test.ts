/*
  Author: Runor Ewhro
  description: checks that the echo legality checks agree with the editor's commit step and the quick build, and
               that each table violation is reported.
*/

import { describe, expect, it } from 'vitest'
import { getEchoById, listEchoes } from '@/data/catalog/echoCatalogService'
import { ECHO_MAIN_STATS, ECHO_SIDE_STATS, SUBSTAT_KEYS, getSbstStepP } from '@/data/gameData/catalog/echoStats'
import type { EchoInstance } from '@/domain/entities/runtime'
import { generateQuickBuild, makeQuickConfig } from '@/modules/simulation/features/echoes/lib/quickSetup'
import { echoIssues, legalizeEcho, loadoutIssues, MAX_SUBSTATS } from '../echoLegality'

const rolledKeys = () => SUBSTAT_KEYS.filter((key) => getSbstStepP(key).length > 0)

// substat lines between two rolls, which the commit step snaps
const offRollSubstats = (count: number): Array<[string, number]> => rolledKeys().slice(0, count).map((key) => {
  const steps = getSbstStepP(key)
  return [key, (steps[0] + steps[Math.min(1, steps.length - 1)]) / 2 + 0.01]
})

function legalEcho(): EchoInstance {
  const definition = listEchoes().find((echo) => echo.cost === 4)!
  const [key, value] = Object.entries(ECHO_MAIN_STATS[4])[0]
  const substats = Object.fromEntries(rolledKeys().slice(0, MAX_SUBSTATS).map((stat) => [stat, getSbstStepP(stat)[0]]))
  return { uid: 'u', id: definition.id, set: definition.sets[0], mainEcho: true,
    mainStats: { primary: { key, value }, secondary: { ...ECHO_SIDE_STATS[4] } }, substats }
}

describe('echo legality', () => {
  it('returns committed echoes without issues for every catalog echo, set and primary stat', () => {
    const substats = offRollSubstats(MAX_SUBSTATS)
    let checked = 0
    for (const definition of listEchoes()) {
      for (const set of definition.sets) {
        for (const primaryKey of Object.keys(ECHO_MAIN_STATS[definition.cost] ?? {})) {
          const legal = legalizeEcho({ id: definition.id, set, mainEcho: false, primaryKey, substats })
          expect(legal, `${definition.id}:${set}:${primaryKey}`).not.toBeNull()
          expect(echoIssues(legal!), `${definition.id}:${set}:${primaryKey}`).toEqual([])
          checked += 1
        }
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('rejects drafts with a set, primary stat or substat line off the tables', () => {
    const echo = legalEcho()
    const definition = getEchoById(echo.id)!
    const draft = { id: echo.id, set: echo.set, mainEcho: true, primaryKey: echo.mainStats.primary.key,
      substats: offRollSubstats(2) }
    const [firstKey] = draft.substats[0]

    expect(legalizeEcho(draft)).not.toBeNull()
    expect(legalizeEcho({ ...draft, id: 'missing' })).toBeNull()
    expect(legalizeEcho({ ...draft, set: Math.max(...definition.sets) + 1000 })).toBeNull()
    expect(legalizeEcho({ ...draft, primaryKey: 'missing' })).toBeNull()
    expect(legalizeEcho({ ...draft, substats: [...draft.substats, [firstKey, 1]] })).toBeNull()
    expect(legalizeEcho({ ...draft, substats: [...draft.substats, ['missing', 1]] })).toBeNull()
    expect(legalizeEcho({ ...draft, substats: offRollSubstats(MAX_SUBSTATS + 1) })).toBeNull()
  })

  it('reports each table violation of a legal echo', () => {
    const echo = legalEcho()
    const [firstKey, firstValue] = Object.entries(echo.substats)[0]
    expect(echoIssues(echo)).toEqual([])
    expect(echoIssues({ ...echo, id: 'missing' })).toEqual(['echo_unknown'])
    expect(echoIssues({ ...echo, set: Math.max(...getEchoById(echo.id)!.sets) + 1000 })).toEqual(['set'])
    expect(echoIssues({ ...echo, mainStats: { ...echo.mainStats, primary: { ...echo.mainStats.primary,
      value: echo.mainStats.primary.value + 1 } } })).toEqual(['main_stat'])
    expect(echoIssues({ ...echo, mainStats: { ...echo.mainStats, secondary: { ...ECHO_SIDE_STATS[1] } } }))
      .toEqual(['secondary_stat'])
    expect(echoIssues({ ...echo, substats: { ...echo.substats, [firstKey]: firstValue + 0.05 } })).toEqual(['substat_value'])
    expect(echoIssues({ ...echo, substats: { ...echo.substats, missing: 1 } })).toEqual(['substat_count', 'substat_value'])
  })

  it('reports loadouts over the cost limit or with two main echoes', () => {
    const fourCost = listEchoes().find((echo) => echo.cost === 4)!
    const four = { id: fourCost.id, mainEcho: false }
    expect(loadoutIssues([{ ...four, mainEcho: true }, four, four])).toEqual([])
    expect(loadoutIssues([four, four, four, four])).toEqual(['cost'])
    expect(loadoutIssues([{ ...four, mainEcho: true }, { ...four, mainEcho: true }, null])).toEqual(['main_echo'])
  })

  it('generates quick builds without echo or loadout issues for every 4-cost main echo', () => {
    const mains = listEchoes().filter((echo) => echo.cost === 4)
    expect(mains.length).toBeGreaterThan(0)
    for (const main of mains) {
      const echoes = generateQuickBuild({ ...makeQuickConfig(), mainEchoId: main.id })
      expect(loadoutIssues(echoes), main.id).toEqual([])
      for (const echo of echoes) {
        if (echo) expect(echoIssues(echo), `${main.id}:${echo.id}`).toEqual([])
      }
    }
  })
})
