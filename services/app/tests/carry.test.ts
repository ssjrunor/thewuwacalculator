/*
  Author: Runor Ewhro
  description: checks which boards a rollout carries over: one with equal scenarios, cells, fingerprints, anchors and
               units, scored alike by the new code. any difference excludes a board, and a change to a unit every
               build can read excludes all.
*/

import { describe, expect, it } from 'vitest'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { carriedResonators, type CarrySide } from '../src/leaderboard/features/rulesets/carry.ts'
import type { ScenarioRow } from '../src/leaderboard/db/rulesets.ts'

function row(rulesetId: string, resonator: string, team: string, cell: number, fingerprint: string | null = `fp-${resonator}-${team}`): ScenarioRow {
  return { id: `${rulesetId}:${resonator}:${team}:21020086`, rs: 1, ruleset_id: rulesetId, resonator_id: resonator, cell, team_id: team,
    recipe_sha256: 'r', team_key: team, team_rank: cell, weapon_id: '21020086', weapon_rank: 1, weapon_role: 'signature',
    members: JSON.stringify([resonator, '1205']), data_fingerprint: fingerprint }
}

// the new code scores every scenario the same
const holds = () => true

const UNITS = { 'echo:6000001': 'e1', 'set:1': 's1', 'shared:actions.json': 'a', 'enemy:1': 'n', 'def:1108:t1:21020086': 'd1',
  'def:1506:t1:21020086': 'd2', 'plan:t1': 'p', 'selection:1108': 'x', 'selection:1506': 'y', 'selection-team:t1': 'st',
  'weapon:21020086': 'w', 'resonator:1108': 'r1', 'resonator:1506': 'r2', 'resonator:1205': 'r3', 'teammates:t1:1': 't' }

function side(id: string, { units = UNITS as Record<string, string> | null, anchors = { '1108': 'a1', '1506': 'a2' } as Record<string, string>,
  scenarios = [row(id, '1108', 't1', 0), row(id, '1506', 't1', 0)] } = {}): CarrySide {
  const hashes: RulesetManifest['hashes'] = {}
  for (const [resonator, sha256] of Object.entries(anchors)) hashes[`anchors/${resonator}/t1-21020086.json`] = { bytes: 1, sha256 }
  const manifest = { id, anchorPolicy: 'offline-only', files: { anchors: 'anchors/', units: 'units.json', refs: null }, hashes, scenarios: [] } as unknown as RulesetManifest
  return { manifest, units, generator: null, scenarios }
}

describe('carried boards', () => {
  it('carries every board with equal scenarios and reads', () => {
    expect(carriedResonators(side('old'), side('new'), holds)).toEqual(['1108', '1506'])
  })

  it('offers live-search scores one at a time when moving to offline-only scoring', () => {
    const old = side('old'), next = side('new')
    delete old.manifest.anchorPolicy
    expect(carriedResonators(old, next, holds)).toEqual([])
    old.manifest.anchorPolicy = 'offline-only'
    expect(carriedResonators(old, next, holds)).toEqual(['1108', '1506'])
  })

  it('excludes a board with a scenario the new code scores differently or did not check', () => {
    expect(carriedResonators(side('old'), side('new'), (key) => key !== '1506:t1:21020086')).toEqual(['1108'])
    expect(carriedResonators(side('old'), side('new'), () => false)).toEqual([])
  })

  it('reads only its own team slots of the fixed teammate builds', () => {
    expect(carriedResonators(side('old'), side('new', { units: { ...UNITS, 'teammates:t9:1': 'added' } }), holds)).toEqual(['1108', '1506'])
    expect(carriedResonators(side('old'), side('new', { units: { ...UNITS, 'teammates:t1:1': 'changed' } }), holds)).toEqual([])
  })

  it('excludes a board with a changed fingerprint, anchor, scenario unit or cell, and a new board', () => {
    expect(carriedResonators(side('old'), side('new', { scenarios: [row('new', '1108', 't1', 0, 'other'), row('new', '1506', 't1', 0)] }), holds))
      .toEqual(['1506'])
    expect(carriedResonators(side('old'), side('new', { anchors: { '1108': 'a1', '1506': 'changed' } }), holds)).toEqual(['1108'])
    expect(carriedResonators(side('old'), side('new', { units: { ...UNITS, 'selection:1506': 'changed' } }), holds)).toEqual(['1108'])
    expect(carriedResonators(side('old'), side('new', { scenarios: [row('new', '1108', 't1', 1), row('new', '1506', 't1', 0)] }), holds))
      .toEqual(['1506'])
    expect(carriedResonators(side('old'), side('new', { scenarios: [row('new', '1108', 't1', 0), row('new', '1506', 't1', 0),
      row('new', '1609', 't1', 0)] }), holds)).toEqual(['1108', '1506'])
    // an unrecorded data fingerprint prevents a carry
    expect(carriedResonators(side('old', { scenarios: [row('old', '1108', 't1', 0, null), row('old', '1506', 't1', 0)] }), side('new'), holds))
      .toEqual(['1506'])
  })

  it('carries nothing when a shared unit changed or units are missing', () => {
    expect(carriedResonators(side('old'), side('new', { units: { ...UNITS, 'echo:6000001': 'changed' } }), holds)).toEqual([])
    expect(carriedResonators(side('old'), side('new', { units: { ...UNITS, 'echo:6000002': 'added' } }), holds)).toEqual([])
    expect(carriedResonators(side('old'), side('new', { units: null }), holds)).toEqual([])
  })
})
