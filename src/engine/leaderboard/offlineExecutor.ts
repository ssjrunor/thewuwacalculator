/*
  Author: Runor Ewhro
  description: the scoring executor: measures the build on its program (measure.ts) and scores the damage against the
               ruleset's offline anchors for its sequence and energy regen (offlineAnchors.ts). a build short of its
               energy regen requirement in the fight (run.ts fightEnergyRegen) is repaired first and scored on the
               damage after the payment (evaluation/erRepair.ts); the displayed DPR and breakdown are the submitted
               build's.
*/

import type { ScoredContribution } from '@/domain/leaderboard/api'
import type { ScenarioAnchorsFile } from '@/domain/leaderboard/ruleset'
import { scoredMember } from '@/domain/leaderboard/scenarioInput'
import { measureProgramDamage } from '@/engine/evaluation/report'
import { withTeam } from './contribution'
import { evaluationContexts, measureFor, sameDpr } from './measure'
import { anchorErRequirement, verifiedAnchorFor } from './offlineAnchors'
import { peaksOfRun } from './peakControls'
import { evaluationInputs, fightEnergyRegen, runProgram } from './run'
import { buildScore } from './scoreFormula'
import { clock, type ExecutionRequest, type ExecutionResult, type RotationExecutor } from './types'

// an executor that scores on the anchors `anchorsFor` returns per scenario id
export function offlineAnchorExecutor(anchorsFor: (scenarioId: string) => Promise<ScenarioAnchorsFile | null>): RotationExecutor {
  const contextFor = evaluationContexts()
  return async (request) => scoreOnAnchors(request, await anchorsFor(request.def.id))

  function scoreOnAnchors(request: ExecutionRequest, file: ScenarioAnchorsFile | null): ExecutionResult {
    const { def, scenario, input } = request
    const sequence = scoredMember(input)!.sequence
    const missingAnchors = (energyRegen?: number): ExecutionResult => ({ status: 'error', reason: 'offline_anchors_unavailable',
      detail: { scenarioId: def.id, sequence, ...(energyRegen != null ? { energyRegen } : {}) } })
    if (!file?.sequences?.[String(sequence)]?.states?.length) return missingAnchors()
    const t0 = clock()
    const { projection, input: evaluationInput, program } = evaluationInputs(scenario)
    const context = contextFor(evaluationInput, program)
    const echoes = projection.subjectRuntime.build.echoes
    const measured = context.evaluation && measureFor(context, context.evaluation, echoes, request.group)
    const evaluated = measured && measureProgramDamage(context.evaluation!, echoes, anchorErRequirement(file, sequence),
      measured.measure, () => fightEnergyRegen(scenario))
    if (!evaluated) {
      if (runProgram(scenario)?.entries.some(entry => entry.aggregationType === 'damage' && entry.avg > 0)) {
        return { status: 'error', reason: 'rotation_measurement_unavailable' }
      }
      // a program without a damaging hit scores zero against the lowest state
      const anchor = verifiedAnchorFor(file, sequence, -Infinity)
      return anchor ? { status: 'ok', damage: 0, score: 0, ...anchor, contribution: { damage: 0, features: [] },
        omissions: [{ code: 'no-supported-damage' }] } : missingAnchors()
    }
    const anchor = verifiedAnchorFor(file, sequence, evaluated.energyRegen)
    if (!anchor) return missingAnchors(evaluated.energyRegen)
    const erRepair = evaluated.repair?.repair
    const score = erRepair?.short ? 0 : buildScore(evaluated.damage, anchor.anchors)
    if (score == null) return { status: 'error', reason: 'rotation_measurement_unavailable' }
    const t1 = clock()
    // a lean build skips the run on a context with a confirmed compiled DPR, and takes the submitted build's DPR from the
    // compiled measure (measured again after a repair, which uses other echoes). the replay has no DPR, so there only
    // a score-only build skips the run, and the breakdown's fill sets the DPR
    const ownDpr = measured.model === 'compiled' ? (erRepair ? measured.measure(echoes) : evaluated).dpr : undefined
    const lean = measured.model === 'replay' ? request.detail === 'score' && !measured.mismatch
      : (request.detail ?? 'full') !== 'full' && !measured.sampled && context.dpr === 'checked' && ownDpr != null && Number.isFinite(ownDpr)
    let run: { contribution: ScoredContribution; peaks: ReturnType<typeof peaksOfRun> } | null = null
    let dprMismatch = false
    if (!lean) {
      const result = runProgram(scenario)
      if (result) run = { contribution: withTeam(result, projection.subjectRuntime, projection.runtimesById),
        peaks: peaksOfRun(scenario, result.inspection) }
      // the first full run on a compiled context, and each sampled one, checks its DPR
      if (run && context.compiled && context.dpr !== 'failed' && (context.dpr === undefined || measured.sampled)) {
        const compiledDpr = ownDpr ?? context.compiled(echoes).dpr
        if (sameDpr(compiledDpr, run.contribution.damage)) context.dpr = 'checked'
        else { dprMismatch = context.dpr === 'checked'; context.dpr = 'failed' }
      }
    }
    const t2 = clock()
    // compiling and checking are separate stages excluded from the damage time; the run includes contribution.team
    const timing: Record<string, number> = { damage: t1 - t0 - (measured.compileMs ?? 0) - (measured.checkMs ?? 0),
      ...(run ? { run: t2 - t1 } : {}),
      ...(measured.compileMs != null ? { compile: measured.compileMs } : {}), ...(measured.checkMs != null ? { check: measured.checkMs } : {}) }
    const model = { damageModel: measured.model, ...(measured.mismatch ? { damageMismatch: true as const } : {}),
      ...(dprMismatch ? { dprMismatch: true as const } : {}) }
    const shown = run ? { contribution: run.contribution, peaks: run.peaks }
      : lean ? { ...(ownDpr != null ? { dpr: ownDpr } : {}), lean: true as const } : {}
    return { status: 'ok', damage: evaluated.damage, score, ...anchor, energyRegen: evaluated.energyRegen,
      ...(evaluated.fightEnergyRegen != null ? { fightEnergyRegen: evaluated.fightEnergyRegen } : {}),
      ...shown, ...(erRepair ? { erRepair } : {}), timing, ...model }
  }
}
