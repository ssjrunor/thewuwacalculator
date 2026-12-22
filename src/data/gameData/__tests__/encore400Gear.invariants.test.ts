/*
  Author: Runor Ewhro
  description: checks Echo hit counts, Sonata effects, team buffs and optimizer scores.
*/

import { beforeAll, describe, expect, it } from 'vitest'
import { listSkillsFor } from '@/data/catalog/gameDataService'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { getEchoById } from '@/data/catalog/echoCatalogService'
import { initGameData } from '@/data/gameData'
import { combatScenarioId, teamMemberId } from '@/domain/entities/combatScenario'
import type { EchoInstance, ResRuntime } from '@/domain/entities/runtime'
import { calcSkillDamage } from '@/engine/formulas/damage'
import { compOptPay } from '@/engine/optimizer/compiler'
import { evalPrepOptB } from '@/engine/optimizer/results/materialize'
import { prepareResSimulation } from '@/engine/pipeline'
import { prepareRunEnv } from '@/engine/rotation/execute'
import { compilePortableRotation } from '@/engine/rotation/portable/compiler'
import { fillPortableInputs } from '@/engine/rotation/portable/cpu'
import { executeScalarProgram } from '@/engine/rotation/portable/ir'
import { TEAM_INPUT } from '@/engine/rotation/portable/layout'
import { prepSkill } from '@/engine/pipeline/prepareRuntimeSkill'
import { makeEnemy, makeOptSets, makeResRuntime } from '@/engine/runtime/defaults'
import { makeRuntimeMap } from '@/engine/runtime/runtimeAdapters'

const enemy = makeEnemy()
const vowKey = 'echoSet:40:bonus:vowForTomorrow5pc'
const thornsKey = 'echoSet:39:bonus:thornsOfAmbition5pc'
const polemosKey = 'echo:6000244:main:active'
const liberationId = '1513301'
const vowEchoes = ['6000245', '6000235', '6000236', '6000226', '6000228']
const thornsEchoes = ['6000244', '6000234', '6000237', '6000227', '6000229']

beforeAll(async () => { await initGameData({ mode: 'beta' }) })

function runtimeFor(id: string) {
  const runtime = makeResRuntime(getResSeedBy(id)!)
  runtime.base.level = 90
  runtime.state.controls = {}
  return runtime
}

// use zero stat values to isolate the effects of the main Echo and set bonuses
function echoesFor(ids: string[], set: number): EchoInstance[] {
  return ids.map((id, index) => ({
    id, set, uid: id, mainEcho: index === 0,
    mainStats: {
      primary: { key: 'atkPercent', value: 0 },
      secondary: { key: 'atkFlat', value: 0 },
    },
    substats: {},
  }))
}

function prepare(runtime: ResRuntime, skillId: string, team: Record<string, ResRuntime> = {}) {
  return prepSkill({
    runtime, skillId, enemy, seed: getResSeedBy(runtime.id)!,
    runtimesById: makeRuntimeMap(runtime, team),
  })!
}

describe('4.0 Echo and Sonata effects', () => {
  it('applies the Echo hit multipliers and separates Wreckborn Siren’s Intro summon', () => {
    expect(listSkillsFor('echo', '6000244')[0]?.hits).toEqual([
      { count: 1, multiplier: 0.4104 }, { count: 6, multiplier: expect.closeTo(0.0912, 8) },
      { count: 1, multiplier: 1.7784 },
    ])
    expect(listSkillsFor('echo', '6000236')[0]?.hits).toEqual([
      { count: 8, multiplier: expect.closeTo(0.2406, 8) }, { count: 1, multiplier: 0.4501 },
    ])
    expect(listSkillsFor('echo', '6000237')[0]?.hits).toEqual([{ count: 8, multiplier: expect.closeTo(0.2406, 8) }])
    expect(listSkillsFor('echo', '6000238')[0]?.hits).toEqual([
      { count: 1, multiplier: 1.0728 }, { count: 3, multiplier: 0.5364 },
    ])
    for (const id of ['6000234', '6000235']) {
      expect(listSkillsFor('echo', id).map(({ hits }) => hits)).toEqual([
        [{ count: 1, multiplier: 2.1888 }], [{ count: 1, multiplier: 0.5472 }],
      ])
    }
    expect(listSkillsFor('echo', '6000245')[0]).toMatchObject({
      element: 'spectro', scaling: { hp: 1, atk: 0 },
      hits: [{ count: 1, multiplier: 0.094 }, { count: 6, multiplier: 0.0128 }],
    })
    expect(listSkillsFor('echo', '6000243')[0]?.element).toBe('spectro')
  })

  it.each([
    ['tune_concord', 0, 0.2, 16],
    ['tune_concord', 2, 0.2, 40],
    ['tune_concord', 2, 0.7, 100],
    ['tune_rupture', 2, 0.7, 40],
  ] as const)('uses the recipient’s buildup for Bloodbathed in %s at S%i with %f extra rate', (mode, sequence, rate, boost) => {
    const anna = runtimeFor('1213')
    anna.base.sequence = sequence
    const recipient = runtimeFor('1513')
    anna.build.team = [anna.id, recipient.id, null]
    recipient.build.team = [recipient.id, anna.id, null]
    anna.state.controls['resonator:1213:mode:value'] = mode
    recipient.state.manualBuffs.modifiers = [
      { id: 'rate', enabled: true, scope: 'topStat', stat: 'offTuneBuildupRate', value: rate },
    ]
    const stats = () => prepare(recipient, liberationId, { [anna.id]: anna }).context.finalStats
    const before = stats()
    anna.state.controls['resonator:1213:bloodbathed:shifted'] = true
    expect(stats().tbb - before.tbb).toBeCloseTo(boost)
    anna.state.controls['resonator:1213:bloodbathed:bloodthirst'] = 3
    expect(stats().tbb - before.tbb).toBeCloseTo(boost)
    expect(stats().dmgBonus - before.dmgBonus).toBe(mode === 'tune_rupture' ? 6 : 3)
  })

  it('routes Polemos and Thorns to the incoming teammate', () => {
    const wearer = runtimeFor('1213')
    const recipient = runtimeFor('1513')
    wearer.build.echoes = echoesFor(thornsEchoes, 39)
    wearer.build.team = [wearer.id, recipient.id, null]
    recipient.build.team = [recipient.id, wearer.id, null]
    const recipientOff = prepare(recipient, liberationId, { [wearer.id]: wearer }).context.finalStats
    const wearerOff = prepare(wearer, '1213201', { [recipient.id]: recipient }).context.finalStats
    wearer.state.controls[thornsKey] = true
    wearer.state.controls[polemosKey] = true
    const on = prepare(recipient, liberationId, { [wearer.id]: wearer }).context.finalStats
    expect(on.atk.final - recipientOff.atk.final).toBeCloseTo(on.atk.base * 0.5)
    const wearerOn = prepare(wearer, '1213201', { [recipient.id]: recipient }).context.finalStats
    expect(wearerOn.atk.final).toBeCloseTo(wearerOff.atk.final)
    expect(wearerOn.attribute.fusion.dmgBonus).toBeGreaterThanOrEqual(10)
  })

  it('requires five pieces and uses the wearer’s Energy Regen for the team bonus', () => {
    const wearer = runtimeFor('1513')
    const recipient = runtimeFor('1213')
    wearer.build.team = [wearer.id, recipient.id, null]
    recipient.build.team = [recipient.id, wearer.id, null]
    recipient.state.manualBuffs.quick.energyRegen = 130
    wearer.build.echoes = echoesFor(vowEchoes, 40)
    wearer.state.controls[vowKey] = true
    const dmgBonus = () => prepare(recipient, '1213201', { [wearer.id]: wearer }).context.finalStats.attribute.all.dmgBonus
    const wearerStats = prepare(wearer, liberationId, { [recipient.id]: recipient }).context.finalStats
    expect(wearerStats.healingBonus).toBeGreaterThanOrEqual(10)
    expect(dmgBonus()).toBeCloseTo(Math.min(wearerStats.energyRegen * 0.1, 25))
    wearer.state.manualBuffs.quick.energyRegen = 180
    expect(dmgBonus()).toBe(25)
    wearer.build.echoes[4] = null
    expect(dmgBonus()).toBe(0)
  })

  it.each([0, 180])('matches packed damage with Vow and +%s candidate Energy Regen', (candidateEr) => {
    const runtime = runtimeFor('1513')
    const seed = getResSeedBy(runtime.id)!
    const echoes = echoesFor(vowEchoes, 40)
    expect(echoes.every((echo) => getEchoById(echo.id)?.sets.includes(40))).toBe(true)
    echoes[1]!.substats.energyRegen = candidateEr
    runtime.build.echoes = echoes
    runtime.state.controls[vowKey] = true

    const settings = makeOptSets()
    settings.enableGpu = false
    settings.targetSkillId = liberationId
    const payload = compOptPay({
      scenarioId: combatScenarioId('test-encore-vow'),
      memberId: teamMemberId(runtime.id),
      resonatorId: runtime.id, resSeed: seed, runtime, settings, invChs: echoes, enemyProfile: enemy,
    })
    if (payload.mode !== 'targetSkill') throw new Error('Expected target optimizer payload')
    const packed = evalPrepOptB(payload, 0)
    const { skill, context } = prepare(runtime, liberationId)
    const direct = calcSkillDamage(context.finalStats, skill, enemy, runtime.base.level).avg
    expect(packed?.damage).toBeCloseTo(direct, 1)

    const { context: rotationContext } = prepareResSimulation(runtime, seed, enemy)
    const program = compilePortableRotation(
      prepareRunEnv(rotationContext, seed),
      [{ id: 'liberation', type: 'feature', resonatorId: runtime.id, featureId: `damage:${liberationId}` }],
      echoes, new Set(['liberation|0']),
    )
    const inputs = new Float64Array(TEAM_INPUT.count)
    fillPortableInputs(payload, program, [0, 1, 2, 3, 4], 0, inputs)
    expect(executeScalarProgram(program.scalar, inputs)[0]).toBeCloseTo(direct, 5)
  })
})
