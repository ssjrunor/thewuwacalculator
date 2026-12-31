/*
  Author: Runor Ewhro
  description: checks Endstate Matrix scoring: personal total DMG as its own multiplier and the Liberation bonus,
               in replay and compiled scoring and in a saved timeline.
*/

import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { ensureResonatorData } from '@/data/gameData'
import { MATRIX_LIBERATION_PATH, MATRIX_PASSIVE } from '@/data/gameData/matrix/registry'
import type { RotationNode } from '@/domain/gameData/contracts'
import { makeEnemy } from '@/engine/runtime/defaults'
import { createInterpreterEnvironment, interpretTeamActions } from '@/engine/rotationGen'
import { packTimeline } from '@/domain/rotationActions/timelines'
import { createScenario } from '../scenario'
import { teamLedger } from '../teamLedger'
import { evaluationInputs, runProgram } from '../run'
import { programMeasures } from '../measure'

async function setup(ids: string[]) {
  await ensureResonatorData(ids)
  return createScenario({ v: 1, scenarioId: 'test', teamId: 't', scoredSlot: 0, enemy: makeEnemy(),
    members: ids.map((resonatorId, slot) => ({ slot, resonatorId, role: slot ? 'teammate' : 'scored',
      sequence: 0, mode: null, weapon: { id: '21050046', rank: 1 },
      echoes: [{ uid: 'e' + slot, id: '6000199', set: 30, mainEcho: true,
        mainStats: { primary: { key: 'critDmg', value: 44 }, secondary: { key: 'atkFlat', value: 150 } }, substats: {} }] })) })
}

const hit = (resonatorId: string, id = resonatorId): RotationNode => ({
  id, type: 'feature', resonatorId, featureId: `damage:${resonatorId}001`, multiplier: 1,
})

describe('leaderboard Matrix', () => {
  it('applies each personal bonus in full without increasing an unenhanced teammate’s damage', async () => {
    const ids = ['1304', '1105', '1507']
    const scenario = await setup(ids)
    scenario.program.program = ids.map(id => hit(id))
    const bare = structuredClone(scenario)
    for (const member of bare.team.members) delete member.local.controls[MATRIX_PASSIVE]
    const before = runProgram(bare)!.entries
    const after = runProgram(scenario)!.entries
    expect(after).toHaveLength(3)
    for (const [i, pct] of [25, 20, 0].entries()) expect(after[i].avg / before[i].avg).toBeCloseTo(1 + pct / 100, 6)
  })

  it('multiplies personal Matrix damage independently of Final DMG in replay and compiled scoring', async () => {
    const scenario = await setup(['1304', '1105', '1507'])
    scenario.program.program = [
      { type: 'condition', id: 'bonus', resonatorId: '1304', changes: [
        { type: 'set', path: 'runtime.rotation.formula.finalDmg', resonatorId: '1304', value: 20 },
      ] },
      hit('1304'),
    ]
    const baseline = structuredClone(scenario)
    baseline.program.program = [hit('1304')]
    delete baseline.team.members[0]!.local.controls[MATRIX_PASSIVE]
    const expected = runProgram(baseline)!.entries[0]!.avg * 1.2 * 1.25
    expect(runProgram(scenario)!.entries[0]!.avg).toBeCloseTo(expected, 5)
    const measures = programMeasures(scenario)!
    const compiled = measures.compile([['6000199', 30]], () => { throw new Error('unexpected fallback') })!
    expect(compiled(measures.echoes).damage).toBeCloseTo(measures.replay(measures.echoes).damage, 3)
  })

  it('applies a Liberation bonus to a teammate in both replay and compiled scoring', async () => {
    const scenario = await setup(['1507', '1506'])
    scenario.program.program = [hit('1507', 'before'),
      { type: 'condition', id: 'cast', resonatorId: '1506', changes: [
        { type: 'set', path: MATRIX_LIBERATION_PATH, resonatorId: '1506', value: true }] },
      hit('1507', 'after')]
    const run = runProgram(scenario)!
    const { projection } = evaluationInputs(scenario)
    const ledger = teamLedger(run, projection.subjectRuntime, projection.runtimesById)
    expect(ledger.buffs).toContainEqual(expect.objectContaining({ from: '1506', name: 'Endstate Matrix' }))
    const [before, after] = run.entries
    expect(after.avg).toBeGreaterThan(before.avg)
    const measures = programMeasures(scenario)!
    const compiled = measures.compile([['6000199', 30]], () => { throw new Error('unexpected fallback') })!
    expect(compiled(measures.echoes).damage).toBeCloseTo(measures.replay(measures.echoes).damage, 3)
  })

  it('writes independent 30s Liberation windows into a saved timeline', async () => {
    const ids = ['1606', '1506', '1507']
    const scenario = await setup(ids)
    const json = async (path: string) => JSON.parse(await readFile(path + '.json', 'utf8'))
    const env = await createInterpreterEnvironment({ mode: 'beta', gameData: path => json('public/data/beta/' + path),
      interpretationData: path => json('src/data/rotationGen/' + path) })
    const { plan } = await json('src/engine/rotationGen/__tests__/fixtures/team')
    plan.team = ids.map(resonatorId => ({ resonatorId }))
    plan.actions = {}
    plan.sections = [0, 1, 2, 3].map(id => ({ id: String(id), steps: [{ id: String(id), type: 'wait', frames: 600 }] }))
    const names: string[] = []
    plan.timelines = { owns: {}, names, runs: { '0:0': packTimeline({ seconds: 40, events: [
      [0, 'swap', 0], [0, 'cast', 0, 'Liberation - Commedia Improvviso!', 1],
      [300, 'swap', 1], [300, 'cast', 1, 'Liberation - Dawn of Enlightenment', 1],
      [1850, 'cast', 1, "Basic - Chamuel's Star 1", 1], [2200, 'cast', 1, "Basic - Chamuel's Star 1", 1],
    ] }, names, new Map()) } }
    const result = await interpretTeamActions(env, plan, scenario, { allowPartial: true })
    expect(result.status, JSON.stringify(result.diagnostics)).toBe('interpreted')
    if (result.status !== 'interpreted') return
    const writes: unknown[] = []
    JSON.stringify(result.scenario.program.program, (_, value) => {
      if (value?.path === MATRIX_LIBERATION_PATH) writes.push([value.resonatorId, value.value])
      return value
    })
    expect(writes).toEqual([['1606', false], ['1506', false], ['1606', true], ['1506', true], ['1606', false], ['1506', false]])
  })
})
