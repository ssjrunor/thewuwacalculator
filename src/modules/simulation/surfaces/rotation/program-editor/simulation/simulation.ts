/*
  Author: Runor Ewhro
  description: prepares execution inputs for editor and saved scenarios, projects member data, and caches exact
               comparison results of saved rotations.
*/


import type { EnemyProfile } from '@/domain/entities/appState.ts'
import { type SavedRotation } from '@/domain/entities/inventoryStorage.ts'
import type { RotationComparisonSummary } from '@/domain/entities/rotationSummary.ts'
import type { ResRuntime } from '@/domain/entities/runtime.ts'
import type { RotationDamageBasis } from '@/domain/entities/rotationEditorPreferences.ts'
import { projectScenarioRuntimes } from '@/engine/runtime/scenarioRuntime.ts'
import type { RotationNode } from '@/domain/gameData/contracts.ts'
import {
  buildRun,
  memberToReg,
  projectRun,
  type RunResult,
  withRunMetadata,
} from '@/modules/simulation/surfaces/rotation/program-editor/simulation/runProgram.ts'
import type {
  EditorMember,
  EditorSection,
} from '@/modules/simulation/surfaces/rotation/program-editor/model/program.ts'
import { editorSectionsToRotation } from '@/modules/simulation/surfaces/rotation/program-editor/model/toRotationNodes.ts'
import { seedRsntById } from '@/modules/simulation/features/resonator/lib/seedData.ts'
import { visibleRotMembers } from '@/modules/simulation/surfaces/rotation/shared/catalog.ts'
import {
  SimulationBatchRunner,
  type SimulationBatchJob,
} from '@/engine/pipeline/simulationBatch.ts'
import type { PrepWork } from '@/engine/pipeline/preparedWorkspace.ts'
import { prepareResSimulation } from '@/engine/pipeline/index.ts'
import {
  executeRotationProgram,
  executeRotationScore,
  prepareRunEnv,
  prepareRotationProgram,
} from '@/engine/rotation/execute.ts'
import { orderStoredRotationProgram } from '@/engine/rotation/programOrder.ts'
import { collectResonatorIds } from '@/application/persistence/resonatorScope.ts'
import { ensureResonatorData, getGameDataMode, holdResonatorData } from '@/data/gameData'
import { checkStaleBuild } from '@/shared/lib/staleBuild'

function editedRotationSections(
  runtime: ResRuntime | null | undefined,
  sections: EditorSection[],
): Array<{ id: string; title: string; meta: string; items: RotationNode[] }> {
  return runtime
    ? editorSectionsToRotation(sections, runtime.rotation.program ?? [])
    : []
}

export function editedRotationItems(
  runtime: ResRuntime | null | undefined,
  sections: EditorSection[],
): RotationNode[] {
  return editedRotationSections(runtime, sections).flatMap((section) => section.items)
}

function runRuntimeRotation({
  runtime,
  runtimesById,
  targetSelections,
  enemy,
  members,
  items,
  itemSections,
  prepWork,
  detail,
  includeSnapshots,
  includeFlatRows,
  priorPrepareMs = 0,
}: {
  runtime: ResRuntime | null | undefined
  runtimesById: Record<string, ResRuntime>
  targetSelections: Record<string, string | null>
  enemy: EnemyProfile
  members: Parameters<typeof buildRun>[0]['members']
  items?: RotationNode[]
  itemSections?: Parameters<typeof buildRun>[0]['itemSections']
  prepWork?: PrepWork | null
  detail?: 'full' | 'summary'
  includeSnapshots?: boolean
  includeFlatRows?: boolean
  // adapter work completed before entering the canonical runner
  priorPrepareMs?: number
}): RunResult | null {
  const startedAt = performance.now()
  if (!runtime) return null

  const seed = seedRsntById[runtime.id]
  if (!seed) return null

  const result = buildRun({
    runtime,
    seed,
    runtimesById,
    targetSelections,
    items,
    itemSections,
    enemy,
    members,
    prepWork,
    detail,
    includeSnapshots,
    includeFlatRows,
    cacheDetailed: false,
  })
  const wrapperMs = Math.max(0, performance.now() - startedAt - result.timing.totalMs)
  const additionalPrepareMs = priorPrepareMs + wrapperMs
  return withRunMetadata(result, {
    timing: {
      ...result.timing,
      prepareMs: result.timing.prepareMs + additionalPrepareMs,
      totalMs: result.timing.totalMs + additionalPrepareMs,
    },
  })
}

export function runStoredRotation({
  runtime,
  runtimesById,
  targetSelections,
  enemy,
  members,
  prepWork,
  items,
}: {
  runtime: ResRuntime | null | undefined
  runtimesById: Record<string, ResRuntime>
  targetSelections: Record<string, string | null>
  enemy: EnemyProfile
  members: Parameters<typeof buildRun>[0]['members']
  prepWork?: PrepWork | null
  // standing last-run document; defaults to the runtime's persisted program
  items?: RotationNode[]
}): RunResult | null {
  return runRuntimeRotation({
    runtime,
    runtimesById,
    targetSelections,
    enemy,
    members,
    prepWork,
    items,
    includeFlatRows: false,
  })
}

// rebuild a saved rotation from its persisted scenario snapshot
export function runSavedRotation({
  entry,
  detail = 'full',
  includeSnapshots = true,
}: {
  entry: SavedRotation | null | undefined
  detail?: 'full' | 'summary'
  includeSnapshots?: boolean
}): RunResult | null {
  const startedAt = performance.now()
  const rebuilt = rebuildSavedRotation(entry)
  if (!rebuilt) return null
  const { runtime, runtimesById, targetSelections, members } = rebuilt
  return runRuntimeRotation({
    runtime,
    runtimesById,
    targetSelections,
    enemy: entry!.scenario.target,
    members,
    detail,
    includeSnapshots,
    includeFlatRows: false,
    priorPrepareMs: performance.now() - startedAt,
  })
}

function rebuildSavedRotation(entry: SavedRotation | null | undefined) {
  if (!entry) return null
  const projection = projectScenarioRuntimes(entry.scenario)
  return {
    runtime: projection.subjectRuntime,
    runtimesById: projection.runtimesById,
    targetSelections: projection.selectedTargets,
    members: visibleRotMembers(projection.subjectRuntime, projection.runtimesById),
  }
}

// rebuilds member data directly from a saved scenario without executing it
export function savedRotationMembers(
  entry: SavedRotation | null | undefined,
): EditorMember[] {
  const rebuilt = rebuildSavedRotation(entry)
  if (!rebuilt) {
    return []
  }

  // member builds can be projected without executing damage-share calculations
  return rebuilt.members.map((member) => memberToReg(member, 0))
}

export interface SavedRotationComparisonResult {
  average: RotationComparisonSummary
  full: RotationComparisonSummary
}

function comparisonSummary(
  total: { normal: number; crit: number; avg: number },
  resonators: readonly { id: string; normal: number; crit: number; avg: number }[],
  members: ReturnType<typeof visibleRotMembers>,
): RotationComparisonSummary {
  const contributionById = new Map(resonators.map((entry) => [entry.id, entry]))
  return {
    total: { ...total },
    members: members.map((member) => {
      const contribution = contributionById.get(member.id)
      return {
        id: member.id,
        name: member.name,
        contribution: contribution
          ? {
              normal: contribution.normal,
              avg: contribution.avg,
              crit: contribution.crit,
            }
          : { normal: 0, avg: 0, crit: 0 },
      }
    }),
  }
}

// exact saved-rotation comparison without editor rows, histories, or snapshots
export function runSavedRotationComparison({
  entry,
}: {
  entry: SavedRotation | null | undefined
}): SavedRotationComparisonResult | null {
  const rebuilt = rebuildSavedRotation(entry)
  if (!rebuilt) return null
  const seed = seedRsntById[rebuilt.runtime.id]
  if (!seed) return null
  const prepared = prepareResSimulation(
    rebuilt.runtime,
    seed,
    entry!.scenario.target,
    rebuilt.runtimesById,
    rebuilt.targetSelections,
  )
  const orderedItems = orderStoredRotationProgram(rebuilt.runtime.rotation.program)
  const score = executeRotationScore(
    prepareRunEnv(prepared.context, seed),
    prepareRotationProgram(orderedItems),
    { aggregationType: 'damage' },
  )
  return {
    average: comparisonSummary(score.normalizedTotal, score.normalizedResonators, rebuilt.members),
    full: comparisonSummary(score.total, score.resonators, rebuilt.members),
  }
}

const SAVED_ROTATION_ENGINE_VERSION = 4
const savedSimulationKeyCache = new WeakMap<SavedRotation, string>()
const savedEntryIdentity = new WeakMap<SavedRotation, number>()
let nextSavedEntryIdentity = 0

function objectIdentity<T extends object>(
  value: T,
  identities: WeakMap<T, number>,
  next: () => number,
): number {
  const cached = identities.get(value)
  if (cached !== undefined) return cached
  const identity = next()
  identities.set(value, identity)
  return identity
}

export function savedRotationSimulationKey(entry: SavedRotation): string {
  const cached = savedSimulationKeyCache.get(entry)
  if (cached) return cached
  // store updates replace the immutable saved artifact, so its identity invalidates the cache on every metadata or
  // scenario edit without hashing the scenario
  const entryIdentity = objectIdentity(
    entry,
    savedEntryIdentity,
    () => ++nextSavedEntryIdentity,
  )
  const key = `${SAVED_ROTATION_ENGINE_VERSION}:${entryIdentity}`
  savedSimulationKeyCache.set(entry, key)
  return key
}

export interface SavedRotationJob {
  entry: SavedRotation
  mode: 'comparison' | 'detail'
}

interface SavedRotationWorkerResponse {
  results: Array<{
    id: number
    value?: RunResult | SavedRotationComparisonResult | null
    error?: string
  }>
}

let savedWorker: Worker | null = null
let savedWorkerRequestId = 0
const savedWorkerPending = new Map<number, {
  job: SavedRotationJob
  resolve: (value: RunResult | SavedRotationComparisonResult | null) => void
}>()
let savedWorkerQueue: Array<{ id: number; job: SavedRotationJob }> = []
let savedWorkerFlushQueued = false
let savedWorkerIdleTimer: ReturnType<typeof setTimeout> | null = null

function scheduleSavedWorkerRelease(): void {
  if (savedWorkerPending.size > 0 || savedWorkerQueue.length > 0) return
  if (savedWorkerIdleTimer !== null) clearTimeout(savedWorkerIdleTimer)
  savedWorkerIdleTimer = setTimeout(() => {
    savedWorkerIdleTimer = null
    if (savedWorkerPending.size === 0 && savedWorkerQueue.length === 0) {
      savedWorker?.terminate()
      savedWorker = null
    }
  }, 2_000)
}

export function runSavedRotationJob(job: SavedRotationJob) {
  return job.mode === 'comparison'
    ? runSavedRotationComparison(job)
    : runSavedRotation({ ...job, detail: 'full', includeSnapshots: false })
}

function executeSavedRotationJob(
  job: SavedRotationJob,
): Promise<RunResult | SavedRotationComparisonResult | null> {
  // only the compact comparison result crosses the worker boundary, because a detail projection contains a lazy flat
  // trace and a feature-label reader, which structured cloning does not support
  if (job.mode === 'detail') {
    return Promise.resolve(runSavedRotationJob(job))
  }
  if (typeof Worker === 'undefined') {
    return Promise.resolve(runSavedRotationJob(job))
  }
  if (savedWorkerIdleTimer !== null) clearTimeout(savedWorkerIdleTimer)
  savedWorkerIdleTimer = null
  if (!savedWorker) {
    savedWorker = new Worker(new URL('./savedRotation.worker.ts', import.meta.url), { type: 'module' })
    savedWorker.onmessage = (event: MessageEvent<SavedRotationWorkerResponse>) => {
      for (const result of event.data.results) {
        const pending = savedWorkerPending.get(result.id)
        if (!pending) continue
        savedWorkerPending.delete(result.id)
        if (result.error) {
          pending.resolve(runSavedRotationJob(pending.job))
        } else {
          pending.resolve(result.value ?? null)
        }
      }
      scheduleSavedWorkerRelease()
    }
    savedWorker.onerror = (event) => {
      if (!event.message) void checkStaleBuild()
      const pending = [...savedWorkerPending.values()]
      savedWorkerPending.clear()
      savedWorkerQueue = []
      savedWorkerFlushQueued = false
      savedWorker?.terminate()
      savedWorker = null
      for (const request of pending) {
        request.resolve(runSavedRotationJob(request.job))
      }
    }
  }
  const id = ++savedWorkerRequestId
  return new Promise((resolve) => {
    savedWorkerPending.set(id, { job, resolve })
    savedWorkerQueue.push({ id, job })
    if (savedWorkerFlushQueued) return
    savedWorkerFlushQueued = true
    queueMicrotask(() => {
      savedWorkerFlushQueued = false
      const requests = savedWorkerQueue
      savedWorkerQueue = []
      savedWorker?.postMessage({ requests, gameDataMode: getGameDataMode() })
    })
  })
}

export interface SavedRotationBatch {
  key: string
  jobs: readonly SimulationBatchJob<SavedRotationJob>[]
}

const savedRotationRunner = new SimulationBatchRunner<SavedRotationJob, SavedRotationComparisonResult | null>(
  async (job) => (await executeSavedRotationJob(job)) as SavedRotationComparisonResult | null,
  8,
  64,
  { yieldBeforeExecute: false },
)
const savedRotationDetailRunner = new SimulationBatchRunner<SavedRotationJob, RunResult | null>(
  async (job) => (await executeSavedRotationJob(job)) as RunResult | null,
  3,
  0,
  { yieldBeforeExecute: false },
)

export function prepareSavedRotationBatch(
  entries: readonly SavedRotation[],
): SavedRotationBatch {
  const jobs = entries.map((entry) => ({
    id: entry.id,
    key: savedRotationSimulationKey(entry),
    input: { entry, mode: 'comparison' as const },
  }))
  return {
    key: jobs.map((job) => job.key).join('\u0000'),
    jobs,
  }
}

async function runWithSavedRotationData<T>(
  entries: readonly SavedRotation[],
  run: () => Promise<T>,
): Promise<T> {
  // a saved scenario can include resonators outside the open team, so retain their kits through the run, and cache only
  // complete scores
  const ids = collectResonatorIds(entries)
  if (ids.length === 0) return run()

  const release = holdResonatorData(ids)
  try {
    await ensureResonatorData(ids)
    return await run()
  } finally {
    release()
  }
}

export function runPreparedSavedRotationBatch(
  batch: SavedRotationBatch,
  options: { signal?: AbortSignal } = {},
): Promise<Map<string, SavedRotationComparisonResult | null>> {
  return runWithSavedRotationData(batch.jobs.map((job) => job.input.entry),
    () => savedRotationRunner.run(batch.jobs, options))
}

export function runSavedRotationBatch(
  entries: readonly SavedRotation[],
  options: { signal?: AbortSignal } = {},
): Promise<Map<string, SavedRotationComparisonResult | null>> {
  return runPreparedSavedRotationBatch(prepareSavedRotationBatch(entries), options)
}

// live projections have an editor run, so only inventory entries need detail jobs
export function pendingSavedRotationDetails(
  entries: readonly SavedRotation[],
  requestedIds: readonly string[],
  completed: ReadonlyMap<string, RunResult | null>,
): SavedRotation[] {
  const wanted = new Set(requestedIds)
  return entries.filter((entry) => wanted.has(entry.id) && !completed.has(entry.id))
}

// build detailed editor projections for the saved rotations being inspected
export function runSavedRotationDetailBatch(
  entries: readonly SavedRotation[],
  options: { signal?: AbortSignal } = {},
): Promise<Map<string, RunResult | null>> {
  return runWithSavedRotationData(entries, () => savedRotationDetailRunner.run(
    entries.map((entry) => ({
      id: entry.id,
      key: `${savedRotationSimulationKey(entry)}\u0000detail`,
      input: { entry, mode: 'detail' as const },
    })), options))
}

export function savedRotationSummary(
  run: RunResult | SavedRotationComparisonResult,
  damageBasis: RotationDamageBasis = 'avg',
): RotationComparisonSummary {
  if ('average' in run) {
    return damageBasis === 'full' ? run.full : run.average
  }
  const summary = damageBasis === 'full' ? run.fullSummary : run.summary
  const contributionById = new Map(summary.resonators.map((group) => [group.id, group]))
  return {
    total: { ...summary.total },
    members: run.members.map((member) => {
      const contribution = contributionById.get(member.id)
      return {
        id: member.id,
        name: member.name,
        contribution: contribution
          ? {
              normal: contribution.normal,
              avg: contribution.avg,
              crit: contribution.crit,
            }
          : { normal: 0, avg: 0, crit: 0 },
      }
    }),
  }
}

function appendToMain(
  sections: ReturnType<typeof editedRotationSections>,
  items: RotationNode[],
): ReturnType<typeof editedRotationSections> {
  if (items.length === 0) return sections

  const target = sections.some((section) => section.id === 'main')
    ? 'main'
    : sections.at(-1)?.id

  return sections.map((section) => (
    section.id === target
      ? { ...section, items: [...section.items, ...items] }
      : section
  ))
}

function collectNodeIds(items: readonly RotationNode[], into = new Set<string>()): Set<string> {
  for (const node of items) {
    into.add(node.id)
    if (node.type === 'feature' && node.attached) {
      collectNodeIds(node.attached.conditions, into)
      collectNodeIds(node.attached.features, into)
    } else if (node.type === 'repeat' || node.type === 'uptime') {
      collectNodeIds(node.items, into)
      if (node.type === 'uptime' && node.setup) collectNodeIds(node.setup, into)
    } else if (node.type === 'loop' && node.kind === 'start' && node.passForks) {
      for (const body of Object.values(node.passForks)) collectNodeIds(body, into)
    }
  }
  return into
}

// run the exact standing program, retaining only inserted execution rows
export function projectAppendedRotation({
  runtime,
  runtimesById,
  targetSelections,
  enemy,
  members,
  sections,
  append,
  prepWork,
}: {
  runtime: ResRuntime | null | undefined
  runtimesById: Record<string, ResRuntime>
  targetSelections: Record<string, string | null>
  enemy: EnemyProfile
  members: Parameters<typeof buildRun>[0]['members']
  sections: EditorSection[]
  append: RotationNode[]
  prepWork?: PrepWork | null
}): EditorSection[] {
  if (!runtime || append.length === 0) return []
  const seed = seedRsntById[runtime.id]
  if (!seed) return []
  const programSections = appendToMain(editedRotationSections(runtime, sections), append)
  const items = programSections.flatMap((section) => section.items)
  const reusableEnvironment = prepWork?.actRt === runtime
    && prepWork.activeSeed?.id === seed.id
    && prepWork.enemy === enemy
    ? prepWork.rotNvrn
    : null
  const environment = reusableEnvironment ?? prepareRunEnv(
    prepareResSimulation(runtime, seed, enemy, runtimesById, targetSelections).context,
    seed,
  )
  const execution = executeRotationProgram(
    environment,
    prepareRotationProgram(items),
    { inspect: true, includeSnapshots: true, captureNodeIds: collectNodeIds(append) },
  )
  return projectRun({
    runtime,
    seed,
    runtimesById,
    targetSelections,
    enemy,
    members,
    itemSections: programSections,
    execution: {
      entries: execution.entries,
      inspection: execution.inspection,
      prepareMs: 0,
      executeMs: 0,
      cacheHit: false,
    },
    includeFlatRows: false,
  }).sections
}

export function runEditedRotation({
  runtime,
  runtimesById,
  targetSelections,
  enemy,
  members,
  sections,
  append = [],
  prepWork,
}: {
  runtime: ResRuntime | null | undefined
  runtimesById: Record<string, ResRuntime>
  targetSelections: Record<string, string | null>
  enemy: EnemyProfile
  members: Parameters<typeof buildRun>[0]['members']
  sections: EditorSection[]
  append?: RotationNode[]
  prepWork?: PrepWork | null
}): { result: RunResult; items: RotationNode[] } | null {
  const startedAt = performance.now()
  const itemSections = appendToMain(editedRotationSections(runtime, sections), append)
  const result = runRuntimeRotation({
    runtime,
    runtimesById,
    targetSelections,
    enemy,
    members,
    itemSections,
    prepWork,
    priorPrepareMs: performance.now() - startedAt,
  })
  return result ? { result, items: itemSections.flatMap(section => section.items) } : null
}
