/*
  Author: Runor Ewhro
  description: checks the ruleset reader: a file read by two readers is fetched once, a later reader waits for a
               prefetch, and scenarioFiles lists every file that scoring a scenario reads.
*/

import { describe, expect, it } from 'vitest'
import { openRuleset, scenarioFiles, type RulesetFiles } from '@/engine/leaderboard'
import { sha256Hex } from '@/domain/leaderboard/canonical'
import { LEADERBOARD_ENGINE_VER, ROTATION_GEN_VER } from '@/engine/leaderboard/version'
import type { ScenarioDef } from '@/domain/leaderboard/ruleset'

const encoder = new TextEncoder()

const def = {
  id: 'rs:1409:t500:21020056', resonatorId: '1409', teamId: 't500', teamKey: '1407-1409-1508', teamRank: 1,
  weapon: { id: '21020056', rank: 1, role: 'signature' },
  members: [
    { isContext: false, mode: null, resonatorId: '1407', slot: 0, teamSlot: 't500:0' },
    { isContext: false, mode: null, resonatorId: '1508', slot: 1, teamSlot: 't500:1' },
    { isContext: true, mode: null, resonatorId: '1409', slot: 2, teamSlot: null },
  ],
} as unknown as ScenarioDef

const layout = (weapon: string, team: string) => ({ weapon, rank: 1, sequence: 0, echoes: [],
  outfits: [{ sets: [], mainEcho: '1', mainSlot: 0, teams: [team] }] })

// a package of these files, with a manifest hashing each; `reads` counts every read by path
async function packageOf(extra: Record<string, unknown> = {}) {
  const contents: Record<string, unknown> = {
    'teammates.json': { schema: 1, source: 'test', resonators: { 1407: { builds: [layout('21010056', 't500:0')] },
      1508: { builds: [layout('21030026', 't500:1')] } } },
    'actions/t500.json': { plan: 't500' },
    'data/weapons/catalog.json': { weapons: [] },
    'anchors/1409/t500-21020056.json': { anchors: [] },
    ...extra,
  }
  const bytes = new Map(Object.entries(contents).map(([path, value]) => [path, encoder.encode(JSON.stringify(value))]))
  const hashes = Object.fromEntries(await Promise.all([...bytes].map(async ([path, file]) => [path, { bytes: file.byteLength, sha256: await sha256Hex(file) }])))
  const manifest = { schema: 1, id: 'rs', engineVer: LEADERBOARD_ENGINE_VER, rotationVer: ROTATION_GEN_VER, dataMode: 'live', scenarios: [def],
    hashes, files: { teammates: 'teammates.json', recipes: 'actions/', gameData: 'data/', interpreter: 'interpreter/',
      anchors: 'anchors/', units: null, scenarios: 'scenarios.json' } }
  bytes.set('manifest.json', encoder.encode(JSON.stringify(manifest)))
  const reads: Record<string, number> = {}
  const files: RulesetFiles = {
    async read(path) {
      reads[path] = (reads[path] ?? 0) + 1
      const file = bytes.get(path)
      return file ? new Uint8Array(file) : null
    },
  }
  return { files, reads }
}

describe('ruleset reader', () => {
  it('reads a file once for both of its readers', async () => {
    const { files, reads } = await packageOf()
    const ruleset = await openRuleset(files)
    const [response, parsed] = await Promise.all([ruleset.gameDataReader('/data/live/weapons/catalog.json'), ruleset.gameData('weapons/catalog')])
    expect([await response.json(), parsed]).toEqual([{ weapons: [] }, { weapons: [] }])
    expect(reads['data/weapons/catalog.json']).toBe(1)
  })

  it('reads a prefetched file once, skips missing paths, and lists a scenario\'s files', async () => {
    const { files, reads } = await packageOf()
    const ruleset = await openRuleset(files)
    const paths = scenarioFiles(ruleset, def)
    expect(paths).toEqual([
      'actions/t500.json',
      'interpreter/characters/1407.json', 'data/resonators/runtime-bundles/1407.json',
      'interpreter/characters/1508.json', 'data/resonators/runtime-bundles/1508.json',
      'interpreter/characters/1409.json', 'data/resonators/runtime-bundles/1409.json',
      'data/weapons/runtime-bundles/21020056.json', 'data/weapons/runtime-bundles/21010056.json', 'data/weapons/runtime-bundles/21030026.json',
      'anchors/1409/t500-21020056.json',
    ])
    ruleset.prefetch(paths)
    // only the packaged files were read, each before its first use
    expect(Object.keys(reads).filter((path) => path !== 'manifest.json' && path !== 'teammates.json').sort())
      .toEqual(['actions/t500.json', 'anchors/1409/t500-21020056.json'])
    // the anchors' reader waits for the prefetch without reading again
    expect(await ruleset.anchorsFor(def.id)).toEqual({ anchors: [] })
    expect([reads['actions/t500.json'], reads['anchors/1409/t500-21020056.json']]).toEqual([1, 1])
  })
})
