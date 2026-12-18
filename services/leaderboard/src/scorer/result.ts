/*
  Author: Runor Ewhro
  description: converts a scenario score into the CellResult its board records: flags (over perfect, lean), packed
               stats and detail json.
*/

import { overPerfect, type ScenarioScore } from '@lb/scoring'
import { packStats } from '../shared/statsPack.ts'
import type { CellRef } from '../shared/messages.ts'
import type { CellResult } from '../shared/board.ts'
import type { CellDetail } from '../shared/detail.ts'
import { SCORE_FLAGS } from '../shared/score.ts'
import { scenarioParts } from '@lb/contract/ruleset'

// the board record of a scored cell and its detail
export function cellResult(message: Omit<CellRef, 'res'>, score: ScenarioScore): CellResult {
  const over = overPerfect(score.score)
  if (over) console.warn(`over perfect: ${score.scenarioId} scored ${score.score} (anchors ${JSON.stringify(score.anchors)})`)
  const status = score.status
  const detail: CellDetail = {
    contribution: score.contribution, input: score.input,
    anchors: score.anchors ? { baselineDamage: score.anchors.baselineDamage, benchDamage: score.anchors.benchDamage,
      perfectDamage: score.anchors.perfectDamage } : null,
    deps: score.reads ? { reads: score.reads, energyRegen: score.energyRegen, anchorKey: score.anchorKey, anchorSource: score.anchorSource,
      ...(score.erRepair ? { erRepair: score.erRepair } : {}),
      ...(score.fightEnergyRegen != null ? { fightEnergyRegen: score.fightEnergyRegen } : {}) } : null,
    program: score.programSha256,
    ...(score.programV ? { programV: score.programV } : {}),
    ...(status === 'ok' ? {} : { detail: score.detail }),
    ...(score.lean ? { lean: true as const } : {}),
  }
  return {
    rs: message.rs, local: message.local, gen: message.gen, cell: message.cell, status,
    score: score.score, damage: score.damage, dpr: score.dpr ?? score.contribution?.damage ?? null,
    flags: (over ? SCORE_FLAGS.overPerfect : 0) | (score.lean ? SCORE_FLAGS.lean : 0), reason: score.reason,
    weapon: Number(scenarioParts(message.key).weaponId), stats: score.stats ? packStats(score.stats) : null, detail: JSON.stringify(detail),
  }
}
