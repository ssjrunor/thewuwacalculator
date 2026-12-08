/*
  Author: Runor Ewhro
  description: verifies that build-stat projection includes build-bound
               passives while excluding live combat control state.
*/

import { describe, expect, it } from 'vitest'
import { getResSeedBy, resResBaseSt } from '@/data/catalog/resonatorSeedService.ts'
import { makeResRuntime } from '@/engine/runtime/defaults.ts'
import { getBuildStats } from '@/engine/pipeline/buildStats.ts'
import { makeStatsView } from '@/modules/simulation/model/statsView.ts'

describe('build stats', () => {
  it('includes build-bound resonator passives in their stats', () => {
    const seed = getResSeedBy('1212')
    if (!seed) throw new Error('Missing Jingran seed')
    const runtime = makeResRuntime(seed)
    const stats = getBuildStats(runtime, resResBaseSt(seed, runtime.base.level))
    const healingBonus = Math.min(Math.floor(stats.hp.final / 1000), 50) * 6.2

    expect(stats.healingBonus).toBeCloseTo(healingBonus, 10)
    expect(
      makeStatsView(runtime, stats).secondaryStats.find((row) => row.key === 'healingBonus')?.total,
    ).toBeCloseTo(healingBonus, 10)
  })

  it('changes Jingran’s HP conversion only when a full 1,000 HP is reached', () => {
    const seed = getResSeedBy('1212')!
    const runtime = makeResRuntime(seed)
    runtime.build.weapon = { id: '21010015', level: 90, rank: 1, baseAtk: 587.5 }
    const baseStats = resResBaseSt(seed, runtime.base.level)
    const below = getBuildStats(runtime, { ...baseStats, hp: 25_999 })
    const at = getBuildStats(runtime, { ...baseStats, hp: 26_000 })
    const capped = getBuildStats(runtime, { ...baseStats, hp: 51_500 })

    expect(below.healingBonus).toBeCloseTo(25 * 6.2, 10)
    expect(at.healingBonus).toBeCloseTo(26 * 6.2, 10)
    expect(capped.healingBonus).toBeCloseTo(50 * 6.2, 10)
    expect(below.hp.final).toBe(25_999)
  })

  it('does not promote live combat controls into build stats', () => {
    const seed = getResSeedBy('1212')
    if (!seed) throw new Error('Missing Jingran seed')
    const baseline = makeResRuntime(seed)
    const active = makeResRuntime(seed)
    active.state.controls['resonator:1212:fortune_in_disguise:stacks'] = 3
    const baseStats = resResBaseSt(seed, baseline.base.level)

    expect(getBuildStats(active, baseStats)).toEqual(getBuildStats(baseline, baseStats))
  })

  it('includes a weapon passive while excluding its stack-driven sibling effect', () => {
    const seed = getResSeedBy('1212')
    if (!seed) throw new Error('Missing Jingran seed')
    const runtime = makeResRuntime(seed)
    runtime.build.weapon = { id: '21010015', level: 1, rank: 1, baseAtk: 47 }
    runtime.state.controls['weapon:21010015:passive:stacks'] = 3
    const baseStats = resResBaseSt(seed, runtime.base.level)
    const stats = getBuildStats(runtime, baseStats)

    expect(stats.energyRegen).toBeCloseTo(baseStats.energyRegen + 12.8, 10)
    expect(stats.skillType.resonanceLiberation.dmgBonus).toBe(0)
  })
})
