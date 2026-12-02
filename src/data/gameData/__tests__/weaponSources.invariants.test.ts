/*
  Author: Runor Ewhro
  description: checks that generated weapon controls and effect reads stay connected.
*/

import { describe, expect, it } from 'vitest'
import { listStatesFor } from '@/data/catalog/gameDataService'
import { getResSeedBy } from '@/data/catalog/resonatorSeedService'
import { initGameData } from '@/data/gameData'
import type { SrcPkg } from '@/domain/gameData/contracts.ts'
import { prepSkill } from '@/engine/pipeline/prepareRuntimeSkill'
import { makeEnemy, makeResRuntime } from '@/engine/runtime/defaults'
import { makeRuntimeMap } from '@/engine/runtime/runtimeAdapters'
import { isStateVisible } from '@/engine/services/sourceStateService'
import betaSourcesRaw from '../../../../public/data/beta/weapons/sources.json?raw'
import liveSourcesRaw from '../../../../public/data/live/weapons/sources.json?raw'

const MODES = [
  ['beta', betaSourcesRaw],
  ['live', liveSourcesRaw],
] as const

function collectControlPaths(value: unknown, paths = new Set<string>()): Set<string> {
  if (!value || typeof value !== 'object') return paths
  if (Array.isArray(value)) {
    for (const entry of value) collectControlPaths(entry, paths)
    return paths
  }

  const record = value as Record<string, unknown>
  if (
    record.from === 'sourceRuntime' &&
    typeof record.path === 'string' &&
    record.path.startsWith('state.controls.weapon:')
  ) {
    paths.add(record.path)
  }
  for (const entry of Object.values(record)) collectControlPaths(entry, paths)
  return paths
}

describe('generated weapon source invariants', () => {
  it.each(MODES)('%s keeps every authored control connected to its effects', (_mode, sourcesRaw) => {
    const sources = JSON.parse(sourcesRaw) as SrcPkg[]

    for (const source of sources.filter((candidate) => candidate.source.type === 'weapon')) {
      const declared = new Set((source.states ?? []).map((state) => state.path.replace(/^runtime\./, '')))
      const referenced = collectControlPaths(source.effects ?? [])

      expect(
        [...referenced].filter((path) => !declared.has(path)),
        `${source.source.id} references an undeclared weapon control`,
      ).toEqual([])
      expect(
        [...declared].filter((path) => !referenced.has(path)),
        `${source.source.id} declares a weapon control that no effect reads`,
      ).toEqual([])
    }
  })

  it('applies Old Fang’s rank bonuses and restricts both controls to Calcharo', async () => {
    await initGameData({ mode: 'beta' })
    const weaponId = '21010114'
    const stacks = 'weapon:21010114:passive:liberation_stacks'
    const lawlessZone = 'weapon:21010114:passive:lawless_zone'
    const states = listStatesFor('weapon', weaponId)
    expect(states.map((state) => state.controlKey)).toEqual([stacks, lawlessZone])
    const enemy = makeEnemy()

    for (const [id, skillId] of [['1301', '1301028'], ['1209', '1209021']]) {
      const seed = getResSeedBy(id)!
      const runtime = makeResRuntime(seed)
      runtime.base.level = 90
      runtime.build.weapon = { ...runtime.build.weapon, id: weaponId, level: 90, rank: 1 }
      const stats = () => prepSkill({
        runtime, skillId, seed, enemy, runtimesById: makeRuntimeMap(runtime, {}),
      })!.context.finalStats
      const isCalcharo = id === '1301'
      for (const state of states) {
        expect(isStateVisible(runtime, runtime, state)).toBe(isCalcharo)
      }

      const r1 = stats()
      runtime.build.weapon.rank = 5
      const r5 = stats()
      expect(r1.skillType.resonanceLiberation.dmgBonus).toBe(12)
      expect(r5.skillType.resonanceLiberation.dmgBonus).toBe(24)

      runtime.state.controls[stacks] = 5
      runtime.state.controls[lawlessZone] = true
      const active = stats()
      expect(active.critRate - r5.critRate).toBeCloseTo(isCalcharo ? 100 : 0)
      expect(active.critDmg).toBe(r5.critDmg)
      expect(active.skillType.basicAtk.critDmg).toBe(r5.skillType.basicAtk.critDmg)
      expect(active.skillType.resonanceLiberation.critDmg - r5.skillType.resonanceLiberation.critDmg)
        .toBeCloseTo(isCalcharo ? 72 : 0)

      runtime.build.weapon.rank = 1
      expect(stats().skillType.resonanceLiberation.critDmg - r1.skillType.resonanceLiberation.critDmg)
        .toBeCloseTo(isCalcharo ? 36 : 0)
    }
  })
})
