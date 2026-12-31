/*
  Author: Runor Ewhro
  description: checks the Endstate Matrix game data in every mode and how enhancements resolve onto a scenario's
               seats and members.
*/

import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { matrixCatalog } from '@/data/gameData/matrix/catalog.generated'
import { MATRIX_DATA_PATH } from '@/data/gameData/matrix/registry'
import { MATRIX_FILE, matrixApplied, matrixSeats, matrixSummaries, type MatrixFile } from '../matrix'

describe('Endstate Matrix data', () => {
  it('ships the app module’s scoring table as game data in every mode', async () => {
    expect(MATRIX_FILE).toBe(MATRIX_DATA_PATH)
    for (const mode of ['beta', 'live']) {
      const file = JSON.parse(await readFile(new URL(`../../../../public/data/${mode}/${MATRIX_FILE}`, import.meta.url), 'utf8'))
      expect(file).toEqual({ schema: 1, permanent: matrixCatalog.permanent })
    }
  })

  it('resolves exactly the enhanced seats of a scenario, marking the scored one', () => {
    const table = matrixSummaries({ schema: 1, permanent: matrixCatalog.permanent } as MatrixFile)
    const enhanced = Object.keys(table)
    const plain = ['1102', '1203', '1501'].filter((id) => !table[id])
    const members = [enhanced[0]!, plain[0]!, enhanced[1]!]
    expect(matrixSeats({ resonatorId: members[0]!, members }, table).map(({ slot, scored }) => [slot, scored]))
      .toEqual([[0, true], [2, false]])
    expect(matrixSeats({ resonatorId: plain[0]!, members: plain }, table)).toEqual([])
    expect(matrixSeats({ resonatorId: members[0]!, members }, {})).toEqual([])
  })

  it('applies a carrier’s total DMG to itself and its Liberation buff to the whole team', () => {
    const table = matrixSummaries({ schema: 1, permanent: matrixCatalog.permanent } as MatrixFile)
    const buffing = Object.keys(table).find((id) => table[id]!.liberation)!
    const passiveOnly = Object.keys(table).find((id) => !table[id]!.liberation)!
    const plain = ['1102', '1203', '1501'].find((id) => !table[id])!
    const applied = matrixApplied({ resonatorId: plain, members: [buffing, plain, passiveOnly] }, table)
    expect(applied.map((a) => a.carrier)).toEqual([buffing, passiveOnly])
    expect(applied[0]!.effects.map((e) => [e.kind, e.to])).toEqual([['totalDmg', [buffing]], ['liberation', [plain, buffing, passiveOnly]]])
    expect(applied[1]!.effects.map((e) => [e.kind, e.to])).toEqual([['totalDmg', [passiveOnly]]])
    expect(matrixApplied({ resonatorId: plain, members: [plain] }, table)).toEqual([])
  })
})
