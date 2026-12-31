/*
  Author: Runor Ewhro
  description: the Endstate Matrix catalog and the game data file it ships as.
*/

import type { EffectOp } from '@/domain/gameData/contracts'

export interface MatrixEnhancement {
  resonatorIds: string[]
  description: string
  passive: { type: 'add_top_stat'; stat: 'finalDmg2'; value: { type: 'const'; value: number } }
  afterLiberation?: { durationSeconds: number; operation: EffectOp }
}

export interface MatrixCatalog {
  permanent: MatrixEnhancement[]
  phase: {
    id: number
    name: string
    vigor: string[]
    levels: { id: string; name: string; limit: number; choices: string[] }[]
    buffs: Record<string, { name: string; description: string }>
  }
}

// the scoring table as game data (MATRIX_DATA_PATH)
export interface MatrixDataFile {
  schema: 1
  permanent: MatrixEnhancement[]
}
