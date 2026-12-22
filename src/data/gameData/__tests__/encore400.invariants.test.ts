/*
  Author: Runor Ewhro
  description: checks Lucielle’s skill scaling, Tune damage and enemy vulnerabilities across calculation paths.
*/

import { beforeAll, describe, expect, it } from 'vitest'
import { listSkillsFor } from '@/data/catalog/gameDataService'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { initGameData } from '@/data/gameData'
import { ATTR_ENEMY_RES, type EnemyProfile } from '@/domain/entities/appState'
import type { ResRuntime } from '@/domain/entities/runtime'
import { runDetailedResRotation } from '@/engine/pipeline'
import { calcSkillDamage } from '@/engine/formulas/damage'
import { prepSkill } from '@/engine/pipeline/prepareRuntimeSkill'
import { resolveSkill } from '@/engine/pipeline/resolveSkill'
import { lowerDamage, lowerSkill } from '@/engine/rotation/portable/damage'
import { executeScalarProgram } from '@/engine/rotation/portable/ir'
import { PortableTeam } from '@/engine/rotation/portable/team'
import { makeEnemy, mkMaxResRt } from '@/engine/runtime/defaults'
import { makeRuntimeMap } from '@/engine/runtime/runtimeAdapters'
import { isOptDmgSkll } from '@/engine/search/score/eligibility'
import { makeOptContext } from '@/engine/search/context/compiled'
import { packTargetCtx } from '@/engine/search/context/pack'
import { buildSetRows } from '@/engine/search/encode/sets'
import { ECHO_STAT, ECHO_STAT_STRIDE, MAIN_BUFF_LEN } from '@/engine/search/layout/echoLayout'
import { evalTarget } from '@/engine/search/score/evaluate'

const enemy = makeEnemy()
const lucielleId = '1513'

function prepare(runtime: ResRuntime, skillId: string, target = enemy) {
  return prepSkill({
    runtime, skillId, enemy: target, seed: getResSeedBy(runtime.id)!,
    runtimesById: makeRuntimeMap(runtime, {}),
  })!
}

beforeAll(async () => { await initGameData({ mode: 'beta' }) })

describe('Lucielle damage', () => {
  it('retains both Quick Draw - Overcharge packets and their individual buildup', () => {
    const runtime = mkMaxResRt(getResSeedBy(lucielleId)!, 0)
    const packets = prepare(runtime, '1513106').skill.damageEntries ?? []
    expect(packets).toHaveLength(2)
    expect([...packets].sort((a, b) => a.hitIndex! - b.hitIndex!)).toMatchObject([
      { id: '1513201001:overcharge', count: 1, weakness: 0.704, energy: 2.2 },
      { id: '1513201002', count: 5, weakness: 0.2112, energy: 0.66 },
    ])
  })

  it.each([0, 6])('applies capped Energy Regen scaling in direct and packed damage at sequence %s', (sequence) => {
    const runtime = mkMaxResRt(getResSeedBy(lucielleId)!, sequence)
    runtime.state.controls = {
      'resonator:1513:reel_in_ready:active': true,
      'resonator:1513:team_synchrony:active': true,
      'resonator:1513:heartforge_pursuit:active': true,
      'resonator:1513:heartforge_ambush:active': true,
    }

    for (const skillId of ['1513301', '1513701', '1513101']) {
      const { skill, context } = prepare(runtime, skillId)
      const compiled = makeOptContext({
        resonatorId: lucielleId, runtime, skill, finalStats: context.finalStats, enemy,
      })
      const packed = packTargetCtx({
        compiled, skill, runtime, comboN: 1, comboK: 1, comboCount: 1,
        comboBaseIndex: 0, lockEchoIdx: -1, setRtMask: 0,
      })
      for (const candidateEr of [0, 30, 160]) {
        const stats = new Float32Array(ECHO_STAT_STRIDE)
        stats[ECHO_STAT.energyRegen] = candidateEr
        const packedResult = evalTarget({
          context: packed, stats, setConstLut: buildSetRows(runtime),
          mainEchoBuffs: new Float32Array(MAIN_BUFF_LEN), sets: new Uint8Array(1),
          kinds: new Uint16Array(1), comboIds: new Int32Array([0]), mainIndex: 0,
        })!
        const candidate = structuredClone(runtime)
        candidate.state.manualBuffs.quick.energyRegen += candidateEr
        const candidateSkill = prepare(candidate, skillId)
        const finalStats = candidateSkill.context.finalStats
        const excess = Math.min(160, Math.max(0, finalStats.energyRegen - 100))
        const rate = skillId === '1513301' ? 0.75 : skillId === '1513701' && sequence >= 5 ? 0.25 : 0
        const adjustedSkill = candidateSkill.skill
        expect(adjustedSkill.skillFinalDmg ?? 0).toBeCloseTo(excess * rate)
        const damage = calcSkillDamage(finalStats, adjustedSkill, enemy, runtime.base.level).avg
        const label = `${skillId} +${candidateEr} ER`
        expect(packedResult.damage, label).toBeCloseTo(damage, 1)
        if (skillId === '1513301') {
          const raw = listSkillsFor('resonator', lucielleId).find((row) => row.id === skillId)!
          const portable = new PortableTeam(candidateSkill.context.graph, enemy, lucielleId, [])
          const lane = candidateSkill.context.numericLane!
          const lowered = lowerSkill(portable, lane, resolveSkill(candidate, raw), {
            id: 'damage:1513301', skillId, label: raw.label,
            source: { type: 'resonator', id: lucielleId },
          })
          const avg = lowerDamage(portable, lane, lowered, portable.finals[lane]!, {}, portable.ir.one)
          const program = portable.ir.finish([avg])
          const score = executeScalarProgram(program, new Float64Array(program.inputCount))[0]
          expect(score, label).toBeCloseTo(damage, 6)
        }
        const withoutSkillFinalDmg = calcSkillDamage(finalStats, { ...adjustedSkill, skillFinalDmg: 0 }, enemy, runtime.base.level).avg
        expect(damage / withoutSkillFinalDmg, label).toBeCloseTo(
          (100 + finalStats.finalDmg + excess * rate) / (100 + finalStats.finalDmg),
        )
      }
    }
  })
})

describe('Tune response damage', () => {
  function checkTunePaths(runtime: ResRuntime, skillId: string, target: EnemyProfile, expected: number) {
    const id = runtime.id
    const seed = getResSeedBy(id)!
    const { skill, context } = prepare(runtime, skillId, target)
    const rotation = runDetailedResRotation(runtime, seed, target, {}, {}, {
      items: [{ id: 'tune', type: 'feature', resonatorId: id, featureId: `damage:${skillId}` }],
    })
    expect(rotation.entries).toHaveLength(1)
    expect(rotation.entries[0].avg).toBeCloseTo(expected, 5)

    const raw = listSkillsFor('resonator', id).find((row) => row.id === skillId)!
    const portable = new PortableTeam(context.graph, target, id, [])
    const lane = context.numericLane!
    const lowered = lowerSkill(portable, lane, resolveSkill(runtime, raw), {
      id: `damage:${skillId}`, skillId, label: raw.label, source: { type: 'resonator', id },
    })
    const avg = lowerDamage(portable, lane, lowered, portable.finals[lane]!, {}, portable.ir.one)
    const program = portable.ir.finish([avg])
    expect(executeScalarProgram(program, new Float64Array(program.inputCount))[0]).toBeCloseTo(expected, 5)

    const compiled = makeOptContext({ resonatorId: id, runtime, skill, finalStats: context.finalStats, enemy: target })
    const packed = packTargetCtx({
      compiled, skill, runtime, comboN: 1, comboK: 1, comboCount: 1,
      comboBaseIndex: 0, lockEchoIdx: -1, setRtMask: 0,
    })
    const result = evalTarget({
      context: packed, stats: new Float32Array(ECHO_STAT_STRIDE), setConstLut: buildSetRows(runtime),
      mainEchoBuffs: new Float32Array(MAIN_BUFF_LEN), sets: new Uint8Array(1),
      kinds: new Uint16Array(1), comboIds: new Int32Array([0]), mainIndex: 0,
    })!
    expect(result.damage).toBeCloseTo(expected, 1)
  }

  it.each([
    { id: '1213', skillId: '1213504', coefficient: 1.9881, tuneBase: 10028.7036486, level: 90, enemyClass: 4 },
    { id: '1513', skillId: '1513604', coefficient: 0.2983, tuneBase: 437.0762311, level: 80, enemyClass: 1 },
  ])('shares level $level and class $enemyClass scaling for $skillId across damage paths', ({
    id, skillId, coefficient, tuneBase, level, enemyClass,
  }) => {
    const sequence = 1
    const seed = getResSeedBy(id)!
    const runtime = mkMaxResRt(seed, sequence)
    runtime.base.level = level
    runtime.state.controls = {}
    runtime.state.manualBuffs.modifiers = [
      { id: 'boost', enabled: true, scope: 'topStat', stat: 'tuneBreakBoost', value: 30 },
      { id: 'dealt', enabled: true, scope: 'topStat', stat: 'finalDmg', value: 24 },
      { id: 'taken', enabled: true, scope: 'skillType', skillType: 'tuneConcord', mod: 'dmgVuln', value: 15 },
      { id: 'bonus', enabled: true, scope: 'topStat', stat: 'dmgBonus', value: 100 },
      { id: 'amp', enabled: true, scope: 'topStat', stat: 'amplify', value: 100 },
    ]
    runtime.state.manualBuffs.quick.critRate = 100
    runtime.state.manualBuffs.quick.critDmg = 100

    const baselineTarget = { ...enemy, class: enemyClass }
    const plain = prepare(runtime, skillId, baselineTarget)
    const target: EnemyProfile = {
      ...baselineTarget, id: 'concord-test', source: 'custom', level: 120,
      res: { ...enemy.res, [ATTR_ENEMY_RES[plain.skill.element]]: 100 },
    }
    const { skill, context } = prepare(runtime, skillId, target)
    expect(skill.archetype).toBe('tuneConcord')
    expect(skill.multiplier).toBeCloseTo(coefficient, 8)
    expect(isOptDmgSkll(skill)).toBe(true)
    const damage = calcSkillDamage(context.finalStats, skill, target, level)
    const expected = tuneBase * coefficient * 1.4 * 1.24 * 1.15
    expect(damage.normal).toBeCloseTo(expected, 5)
    expect(damage.crit).toBe(damage.normal)
    expect(damage.avg).toBe(damage.normal)
    expect(calcSkillDamage(plain.context.finalStats, plain.skill, baselineTarget, level).avg).toBe(damage.avg)
    checkTunePaths(runtime, skillId, target, expected)
  })

  it('applies live vulnerabilities only to the matching damage types', () => {
    const runtime = mkMaxResRt(getResSeedBy(lucielleId)!, 1)
    runtime.state.controls = {}
    const stats = (id: string, status: EnemyProfile['status'] = { tuneStrain: 0 }) =>
      prepare(runtime, '1513604', { ...enemy, id, source: 'catalog', status }).context.finalStats
    const polemos = stats('340000350')
    expect(polemos.skillType.tuneConcord.dmgVuln).toBe(60)
    expect(polemos.skillType.tuneRupture.dmgVuln).toBe(0)
    const ceto = stats('340000340', { tuneStrain: 0, tuneRuptureShifting: true })
    expect(ceto.skillType.tuneRupture.dmgVuln).toBe(80)
    expect(ceto.skillType.tuneConcord.dmgVuln).toBe(0)
    expect(ceto.dmgVuln - stats('340000340').dmgVuln).toBe(20)
    for (const id of ['340000360', '340000380']) {
      const satoris = stats(id, { tuneStrain: 0, satorisEchoStacks: 3 })
      expect(satoris.skillType.echoSkill.dmgVuln).toBe(36)
      expect(satoris.skillType.basicAtk.dmgVuln).toBe(0)
    }
  })

  it('ignores enemy Off-Tune for the S1 Rupture hit and increases its multiplier at S4', () => {
    const seed = getResSeedBy(lucielleId)!
    const id = '1513:quick-draw-perfect:s1'
    expect(prepare(mkMaxResRt(seed, 0), id)).toBeNull()
    const avg = (sequence: number, enemyClass: number) => {
      const runtime = mkMaxResRt(seed, sequence)
      const target = { ...enemy, class: enemyClass }
      const { skill, context } = prepare(runtime, id, target)
      expect(skill.archetype).toBe('tuneRupture')
      expect(skill.triggeredBy).toBeUndefined()
      expect(skill.multiplier).toBeCloseTo(14.5 * (sequence >= 4 ? 1.3 : 1))
      return calcSkillDamage(context.finalStats, skill, target, runtime.base.level).avg
    }
    const s1 = avg(1, 1)
    expect(s1).toBeGreaterThan(0)
    expect(avg(1, 4)).toBeCloseTo(s1)
    expect(avg(4, 4)).toBeCloseTo(s1 * 1.3)

    const ceto: EnemyProfile = {
      ...enemy, id: '340000340', source: 'catalog', class: 3, level: 100,
      status: { tuneStrain: 0, tuneRuptureShifting: true }, res: { ...enemy.res, 5: 40 },
    }
    const runtime = mkMaxResRt(seed, 4)
    runtime.state.controls = {}
    // apply the level 90 base, S1 and S4 multipliers, Tune Break Boost, Spectro RES, double DEF and both Ceto
    // vulnerabilities
    const expected = 255.83427675 * 14.5 * 1.3 * 1.1 * 0.6 * (1520 / (1520 + 3184)) * 2
    checkTunePaths(runtime, id, ceto, expected)
  })
})
