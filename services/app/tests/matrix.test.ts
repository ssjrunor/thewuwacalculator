/*
  Author: Runor Ewhro
  description: checks the Endstate Matrix table a ruleset serves from its frozen game data, and that each
               enhancement hashes into its resonator's unit.
*/

import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { MATRIX_FILE, type MatrixFile } from '@lb/contract/matrix'
import { rulesetMatrix } from '../src/leaderboard/features/boards/boards.ts'
import { contentKey, rulesetKey } from '../src/leaderboard/shared/r2.ts'
import { packageUnits } from '../tools/lib/units.mjs'

const fileText = await readFile(new URL(`../../../public/data/beta/${MATRIX_FILE}`, import.meta.url), 'utf8')
const file = JSON.parse(fileText) as MatrixFile

function bucket(objects: Record<string, string>): R2Bucket {
  return { get: async (key: string) => key in objects
    ? { json: async () => JSON.parse(objects[key]!), text: async () => objects[key]! } : null } as unknown as R2Bucket
}

const manifest = (hashes: Record<string, { sha256: string }>) => JSON.stringify({ files: { gameData: 'data/' }, hashes })

describe('Endstate Matrix on a ruleset', () => {
  it('serves the ruleset’s frozen table for every enhanced resonator, and none for a ruleset packaged without it', async () => {
    const r2 = bucket({
      [rulesetKey('with', 'manifest.json')]: manifest({ [`data/${MATRIX_FILE}`]: { sha256: 'm1' } }),
      [contentKey('m1')]: fileText,
      [rulesetKey('without', 'manifest.json')]: manifest({}),
    })
    const table = await rulesetMatrix(r2, 'with')
    const ids = file.permanent.flatMap((entry) => entry.resonatorIds)
    expect(Object.keys(table).sort()).toEqual([...new Set(ids)].sort())
    for (const entry of file.permanent) {
      for (const id of entry.resonatorIds) {
        expect(table[id]!.description).toBe(entry.description)
        expect(table[id]!.totalDmg).toBe(entry.passive.value.value)
        expect(table[id]!.liberation?.seconds ?? null).toBe(entry.afterLiberation?.durationSeconds ?? null)
        if (entry.afterLiberation) expect(table[id]!.liberation!.scope).not.toBeNull()
      }
    }
    expect(await rulesetMatrix(r2, 'without')).toEqual({})
  })

  it('hashes each enhancement into its resonator’s unit, so a change moves only that resonator', () => {
    const units = (matrix: MatrixFile) => packageUnits({ manifest: { id: 'rs', files: {} }, files: new Map([
      ['data/resonators/catalog.json', JSON.stringify(file.permanent.flatMap((entry) => entry.resonatorIds).map((id) => ({ id })))],
      [`data/${MATRIX_FILE}`, JSON.stringify(matrix)],
    ]) }) as Map<string, string>
    const [first, ...rest] = file.permanent
    const moved = { ...file, permanent: [{ ...first!, description: `${first!.description} ` }, ...rest] }
    const before = units(file)
    const after = units(moved)
    const changed = [...after.keys()].filter((unit) => before.get(unit) !== after.get(unit)).sort()
    expect(changed).toEqual(first!.resonatorIds.map((id) => `resonator:${id}`).sort())
    // a group gaining a resonator moves no other member of the group
    const regrouped = units({ ...file, permanent: [{ ...first!, resonatorIds: [...first!.resonatorIds, 'none'] }, ...rest] })
    expect([...regrouped.keys()].filter((unit) => before.get(unit) !== regrouped.get(unit))).toEqual([`shared:data/${MATRIX_FILE}`])
  })
})
