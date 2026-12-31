/*
  Author: Runor Ewhro
  description: the Endstate Matrix enhancements: the scoring table, from the app module until game data loads,
               and the effects an enhancement adds to its resonator.
*/

import type { EffectDef, EffectOp, SourceState, SrcPkg } from '@/domain/gameData/contracts'
import { matrixCatalog } from './catalog.generated'
import type { MatrixDataFile, MatrixEnhancement } from './types'

export const matrixPhase = matrixCatalog.phase
export const MATRIX_PASSIVE = 'matrix:passive'
export const MATRIX_LIBERATION = 'matrix:liberation'
export const MATRIX_LIBERATION_PATH = `runtime.state.controls.${MATRIX_LIBERATION}`
// the scoring table's game data file (public/data/<mode>/, and each ruleset's data/), written by npm run ingest:matrix
export const MATRIX_DATA_PATH = 'matrix/catalog.json'

const byResonator = (list: readonly MatrixEnhancement[]) =>
  new Map(list.flatMap((enhancement) => enhancement.resonatorIds.map((id) => [id, enhancement] as const)))

// the app module's table until game data loads, then the loaded file's: a scorer reads its ruleset's frozen copy
let permanent = byResonator(matrixCatalog.permanent)

// takes the scoring table from a loaded game data file
export function installMatrixData(file: MatrixDataFile): void {
  if (file?.schema !== 1 || !Array.isArray(file.permanent)) throw new Error('Unsupported Matrix data file')
  permanent = byResonator(file.permanent)
}

// the resonator's enhancement in the current table
export function getMatrixEnhancement(resonatorId: string): MatrixEnhancement | undefined {
  return permanent.get(resonatorId)
}

// the runtime toggle for the after-Liberation effect of resonator `id`'s enhancement
export function matrixLiberationState(id: string): SourceState {
  return {
    id: MATRIX_LIBERATION, label: 'Matrix · Resonance Liberation', source: { type: 'resonator', id },
    ownerKey: `resonator:${id}:matrix`, controlKey: MATRIX_LIBERATION, path: MATRIX_LIBERATION_PATH,
    kind: 'toggle', defaultValue: false,
  }
}

// the effects a resonator's enhancement adds to its source package. the regular and portable evaluators both visit
// each resonator source once per recipient, only leaderboard scenarios seed the controls, and each caster owns its
// timed effect
export function withMatrixEffects(pkg: SrcPkg): SrcPkg {
  const { source } = pkg
  const profile = source.type === 'resonator' && permanent.get(source.id)
  if (!profile) return pkg
  const ownerKey = `resonator:${source.id}:matrix`
  const effect = (control: string, operation: EffectOp): EffectDef => ({
    id: `resonator:${source.id}:${control}`, source, ownerKey, label: 'Endstate Matrix', description: profile.description,
    trigger: 'runtime', targetScope: control === MATRIX_PASSIVE ? 'self' : 'teamWide',
    condition: { type: 'truthy', from: 'sourceRuntime', path: `state.controls.${control}` },
    operations: [operation],
  })
  // the listed "deal N% more total DMG" in full, its own multiplier, as I.R.I.S. and WuWaLab score it
  const passive = effect(MATRIX_PASSIVE, profile.passive)
  if (pkg.effects?.some(entry => entry.id === passive.id)) return pkg
  const effects = [...pkg.effects ?? [], passive]
  if (profile.afterLiberation) effects.push(effect(MATRIX_LIBERATION, profile.afterLiberation.operation))
  return { ...pkg, effects, owners: [...pkg.owners ?? [], {
    id: 'matrix', label: 'Endstate Matrix', source, ownerKey, scope: 'team', kind: 'teamBuff',
    visibleWhen: { type: 'truthy', from: 'sourceRuntime', path: `state.controls.${MATRIX_PASSIVE}` },
  }] }
}
