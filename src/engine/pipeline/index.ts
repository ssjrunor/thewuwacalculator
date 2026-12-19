/*
  Author: Runor Ewhro
  description: prepares combat graphs and contexts for feature and rotation simulation.
*/

import type { CombatGraph, SlotId } from '@/domain/entities/combatGraph'
import type { ResSeed } from '@/domain/entities/runtime'
import type { EnemyProfile } from '@/domain/entities/appState'
import type { ResRuntime } from '@/domain/entities/runtime'
import { findCombatPart } from '@/engine/runtime/combatGraph'
import { prepareRotationGraph, type RotationCombatSetup } from './rotationSetup'
import { makeCombatEnv } from '@/engine/pipeline/buildCombatContext'
import { smltRot } from '@/engine/pipeline/simulateRotation'
import {
  executeRotationProgram,
  prepareRunEnv,
  prepareRotationProgram,
  runDetailedRotation,
  type DetailedRunOpts,
  type InspectEntry,
  type ProgramOpts,
  type RunDetail,
} from '@/engine/rotation/execute'
import type { FeatureResult, RotationNode } from '@/domain/gameData/contracts'
import type { SimResult } from '@/engine/pipeline/types'

export type { RotationCombatSetup } from './rotationSetup'
export {
  tracePreparedRestState,
  traceScenarioRestState,
} from '@/engine/pipeline/scenarioRestTrace'
export type {
  ScenarioRestEffect,
  ScenarioRestEffectId,
  ScenarioRestMemberEffect,
  ScenarioRestMemberIndex,
  ScenarioRestNodeId,
  ScenarioRestOperation,
  ScenarioRestOperationDefinition,
  ScenarioRestResolution,
  ScenarioRestSourceState,
  ScenarioRestStateId,
  ScenarioRestStateTrace,
  ScenarioRestTargetBenefit,
  ScenarioRestTargetEffect,
  ScenarioRestTargetState,
  ScenarioRestTraceIndexes,
  ScenarioRestTraceNode,
} from '@/engine/pipeline/scenarioRestTrace'

export interface PreparedResSimulation {
  graph: CombatGraph
  context: ReturnType<typeof makeCombatEnv>
  runtimesById: Record<string, ResRuntime>
}

// build the shared graph/context boundary for live simulation, inspection, optimizer compilation and suggestion
// evaluation
export function prepareResSimulation(
    runtime: ResRuntime,
    seed: ResSeed,
    enemy: EnemyProfile,
    runtimesById: Record<string, ResRuntime> = {},
    selTrgtByOwn: Record<string, string | null> = {},
    combatSetup?: RotationCombatSetup,
): PreparedResSimulation {
  const graph = prepareRotationGraph({ actRt: runtime, activeSeed: seed, partRts: runtimesById }, selTrgtByOwn, combatSetup)
  const context = makeCombatEnv({
    graph,
    targetSlotId: findCombatPart(graph, runtime.id) ?? 'active',
    enemy,
  })

  return { graph, context, runtimesById }
}

export interface MaterializedResRotation extends PreparedResSimulation {
  entries: FeatureResult[]
  inspection: InspectEntry[]
}

export function materializeResRotation(options: {
  runtime: ResRuntime
  seed: ResSeed
  enemy: EnemyProfile
  items: RotationNode[]
  runtimesById?: Record<string, ResRuntime>
  selectedTargets?: Record<string, string | null>
  detail?: RunDetail
  inspect?: boolean
  includeSnapshots?: boolean
  captureEntries?: boolean
  onDamageInvocation?: ProgramOpts['onDamageInvocation']
}): MaterializedResRotation {
  const prepared = prepareResSimulation(
    options.runtime,
    options.seed,
    options.enemy,
    options.runtimesById,
    options.selectedTargets,
  )
  const execution = executeRotationProgram(
    prepareRunEnv(prepared.context, options.seed),
    prepareRotationProgram(options.items),
    {
      detail: options.detail,
      inspect: options.inspect,
      includeSnapshots: options.includeSnapshots,
      captureEntries: options.captureEntries,
      onDamageInvocation: options.onDamageInvocation,
    },
  )

  return { ...prepared, ...execution }
}

// run a simulation from one active resonator runtime and seed, building a transient graph around it
export function runResSmlt(
    runtime: ResRuntime,
    seed: ResSeed,
    enemy: EnemyProfile,
    runtimesById: Record<string, ResRuntime> = {},
    selTrgtByOwn: Record<string, string | null> = {},
    options: {
      sequence?: RotationNode[]
      program?: RotationNode[]
      detail?: RunDetail
      combatSetup?: RotationCombatSetup
    } = {},
): SimResult {
  const { context } = prepareResSimulation(runtime, seed, enemy, runtimesById, selTrgtByOwn, options.combatSetup)

  // simulate the full rotation/damage pipeline from the resolved context
  return smltRot(context, seed, runtimesById, options)
}

// run a simulation on a built combat graph, with the target slot chosen by the caller
export function runCmbtGrphS(
    graph: CombatGraph,
    targetSlotId: SlotId,
    seed: ResSeed,
    enemy: EnemyProfile,
    options: {
      sequence?: RotationNode[]
      program?: RotationNode[]
      detail?: RunDetail
    } = {},
): SimResult {
  const tgtPart = graph.participants[targetSlotId]

  // build a resonator-id lookup from the graph participants, for simulation helpers that take a runtime map keyed by
  // resonator id
  const rtLkp = Object.fromEntries(
      Object.values(graph.participants).map((participant) => [participant.resonatorId, participant.runtime]),
  )

  if (!tgtPart) {
    throw new Error(`Missing combat graph participant for slot ${targetSlotId}`)
  }

  // resolve the combat context for the chosen slot within the provided graph
  const context = makeCombatEnv({
    graph,
    targetSlotId,
    enemy,
  })

  // simulate from the selected participant's perspective using the shared graph data
  return smltRot(context, seed, rtLkp, options)
}

export function inspectResRotation(
    runtime: ResRuntime,
    seed: ResSeed,
    enemy: EnemyProfile,
    runtimesById: Record<string, ResRuntime> = {},
    selTrgtByOwn: Record<string, string | null> = {},
    options: DetailedRunOpts = {},
): InspectEntry[] {
  // build the same transient graph and context as live simulation, so the inspector reads the same team, routing and
  // enemy state
  const { context } = prepareResSimulation(runtime, seed, enemy, runtimesById, selTrgtByOwn)

  // the inspector reads only node-level trace rows, without full totals
  return runDetailedRotation(context, seed, undefined, options).inspection
}

export function runDetailedResRotation(
    runtime: ResRuntime,
    seed: ResSeed,
    enemy: EnemyProfile,
    runtimesById: Record<string, ResRuntime> = {},
    selTrgtByOwn: Record<string, string | null> = {},
    options: DetailedRunOpts = {},
): { entries: FeatureResult[]; inspection: InspectEntry[] } {
  const { context } = prepareResSimulation(runtime, seed, enemy, runtimesById, selTrgtByOwn)

  return runDetailedRotation(context, seed, undefined, options)
}
