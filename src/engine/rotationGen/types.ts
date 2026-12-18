/*
  Author: Runor Ewhro
  description: defines interpreter inputs, rule records, and generated program results.
*/

import type { CombatScenario } from '../../domain/entities/combatScenario'
import type { RotationNode } from '../../domain/gameData/contracts'
import type { EchoInstance } from '../../domain/entities/runtime'
import type { StatControlSnapshot } from './editor/statControls'

export interface EquipmentVariants {
  resonatorId: string
  mains: readonly string[]
  sets: readonly (readonly [id: number, pieces: number])[]
  loadouts: readonly (readonly EchoInstance[])[]
  weapons?: readonly (readonly [id: string, rank: number])[]
}

export interface InterpretationOptions {
  // scoring accepts supported mechanics and reports optional data gaps; audits are strict by default
  allowPartial?: boolean
  // called by offline validation to capture the complete program before either cleanup stage
  onBeforeCleanup?: (program: readonly RotationNode[]) => void
  // offline anchor frames can share triggers without changing the equipped gear
  equipmentVariants?: EquipmentVariants
  onStatSnapshot?: (nodeId: string, snapshot: StatControlSnapshot) => void
}

// rule operations address heterogeneous JSON values through authored property paths
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RuntimeValue = any
export type RuntimeRecord = Record<string, RuntimeValue>
export type JsonLoader = (path: string) => Promise<unknown>
export type DataMode = 'live' | 'beta'

export interface CharacterRuleLibrary {
  has(id: string | number): boolean
  coverage(id: string | number): Promise<RuntimeRecord | null>
  load(ids: string[], mode: DataMode): Promise<Record<string, RuntimeRecord>>
}

export interface GearLibrary {
  module(kind: 'weapon' | 'mainEcho' | 'sonata', id: number | string, selection?: number): RuntimeRecord
}

export interface InterpreterLoaders {
  mode: DataMode
  // logical paths omit .json and are relative to the ruleset's game-data directory
  gameData: JsonLoader
  // logical paths omit .json and are relative to the interpretation-data directory
  interpretationData: JsonLoader
}

export interface InterpreterEnvironment {
  mode: DataMode
  gameData: JsonLoader
  characters: CharacterRuleLibrary
  gear: GearLibrary
  echoCatalog: RuntimeRecord[]
  echoSources: RuntimeRecord[]
  weaponIds: ReadonlySet<string>
  sonataDefinitions: RuntimeRecord[]
  enemySources: RuntimeRecord[]
}

export interface InterpretationDiagnostics extends RuntimeRecord {
  code?: string
  message?: string
  // set when the program includes values read from the build's stats (editor/statControls.ts), which limits it to
  // that build
  readsBuildStats?: boolean
}

export type InterpretationResult = {
  status: 'interpreted'
  scenario: CombatScenario
  duration: number
  diagnostics: InterpretationDiagnostics
} | {
  status: 'unsupported'
  diagnostics: InterpretationDiagnostics
}
