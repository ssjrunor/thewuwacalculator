/*
  Author: Runor Ewhro
  description: runs the open rotation draft and reconciles its last result after runtime changes.
*/

import { useCallback, useMemo } from 'react'
import { useAppStore } from '@/application/state'
import { cloneRotationNodes } from '@/domain/entities/inventoryStorage'
import type { RotationNode } from '@/domain/gameData/contracts'
import { rotationBodiesEqual } from '@/domain/gameData/loopPasses'
import { useTstStr } from '@/shared/util/toastStore'
import { useRotationEditorSession } from '../state/editorSessionStore'
import { countNodes } from '../model/treeEdit'
import { checkinAllLoopPasses, checkoutAllLoopPasses } from '../model/passCheckout'
import { splitEditorSections } from '../model/sections'
import {
  captureRotationEditSnapshot, emptyRotationEditHistory, refreshRotationHistoryCursor,
  rotationNodeSignatures, rotationSimulationKey, rotationStaleNodeIds,
} from '../interaction/history'
import type { RotationNodeTarget } from '../interaction/nodeNavigation'
import { clampLoopRunSelections } from '../model/executionScope'
import { displayedRunMs, withRunMetadata, type RunResult } from './runProgram'
import { editedRotationItems, runEditedRotation, runStoredRotation } from './simulation'

const NO_STALE_NODES: ReadonlySet<string> = new Set()

type ExecutionInputs = Omit<Parameters<typeof runStoredRotation>[0], 'items'>

export function useProgramExecution(ownerId: string, input: ExecutionInputs,
  storedRotationItems: RotationNode[], initialTarget: (result: RunResult | null) => RotationNodeTarget | null) {
  const persist = useAppStore(state => state.persistRotationProgram)
  const showToast = useTstStr(state => state.show)
  const session = useRotationEditorSession(ownerId, input.prepWork ?? null, () => {
    // a new session runs the stored program and uses it as the execution baseline
    const initialResult = runStoredRotation(input)
    const defaultTarget = initialTarget(initialResult)
    const initialRuns = clampLoopRunSelections(initialResult?.sections ?? [], {
      ...defaultTarget?.loopRuns,
    })
    const initialSections = initialResult
      ? checkoutAllLoopPasses(initialResult.sections, initialRuns)
      : []
    const baselineItems = cloneRotationNodes(storedRotationItems)
    const initialKey = rotationSimulationKey(initialSections, baselineItems)

    return {
      result: initialResult,
      sections: initialSections,
      runsByLoopId: initialRuns,
      lastRanAt: initialResult?.ranAt ?? null,
      editHistory: emptyRotationEditHistory(),
      baselineItems,
      runBaselineKey: initialKey,
      runBaselineSigs: rotationNodeSignatures(initialSections, baselineItems),
      simulationKey: initialKey,
      runInputIdentity: input.prepWork ?? null,
    }
  }, (current) => {
    const nextResult = runStoredRotation({ ...input, items: current.baselineItems })
    if (!nextResult) {
      return { ...current, result: null, runInputIdentity: input.prepWork ?? null }
    }

    // recalculation retains the last run's date and leaves the dirty and share state unchanged
    const refreshedResult = withRunMetadata(nextResult, {
      ranAt: current.result?.ranAt ?? nextResult.ranAt,
    })
    const normalizedBaseline = splitEditorSections(current.baselineItems)
      .flatMap((section) => section.items)
    const currentItems = editedRotationItems(input.runtime, current.sections)

    // a draft that matches its execution baseline accepts the reprojected tree; a diverged draft retains its authored
    // nodes and history, and only its execution result is refreshed
    if (!rotationBodiesEqual(currentItems, normalizedBaseline)) {
      return {
        ...current,
        result: refreshedResult,
        runInputIdentity: input.prepWork ?? null,
      }
    }

    const nextRuns = clampLoopRunSelections(refreshedResult.sections, current.runsByLoopId)
    const nextSections = checkoutAllLoopPasses(refreshedResult.sections, nextRuns)
    const snapshot = captureRotationEditSnapshot(
      nextSections,
      nextRuns,
      current.simulationKey,
      current.lastRanAt,
    )
    return {
      ...current,
      result: refreshedResult,
      sections: nextSections,
      runsByLoopId: nextRuns,
      editHistory: refreshRotationHistoryCursor(current.editHistory, snapshot),
      runInputIdentity: input.prepWork ?? null,
    }
  })

  const { sections, runsByLoopId, updateSession, baselineItems, simulationKey, runBaselineKey, runBaselineSigs } = session
  const simulationDirty = simulationKey !== runBaselineKey

  // compute stale signatures only for dirty drafts and against the last execution baseline
  const staleNodeIds = useMemo(() => {
    if (!simulationDirty) return NO_STALE_NODES
    return rotationStaleNodeIds(
      rotationNodeSignatures(
        checkinAllLoopPasses(sections),
        baselineItems,
        { checkedIn: true },
      ),
      runBaselineSigs,
    )
  }, [baselineItems, runBaselineSigs, sections, simulationDirty])

  const runRotation = useCallback(() => {
    const run = runEditedRotation({ ...input, sections })
    if (!run) return

    // persist the executed program and make it the new baseline
    const { result, items: ranItems } = run
    persist(ranItems, result.ranAt)
    const baselineItems = cloneRotationNodes(ranItems)
    const nextRuns = clampLoopRunSelections(result.sections, runsByLoopId)
    const nextSections = checkoutAllLoopPasses(result.sections, nextRuns)
    const snapshot = captureRotationEditSnapshot(nextSections, nextRuns, undefined, result.ranAt)
    const key = rotationSimulationKey(snapshot.sections, baselineItems, { checkedIn: true })
    snapshot.simulationKey = key
    updateSession(current => ({
      ...current, result, sections: nextSections, runsByLoopId: nextRuns, lastRanAt: result.ranAt,
      editHistory: refreshRotationHistoryCursor(current.editHistory, snapshot),
      baselineItems, simulationKey: key, runBaselineKey: key,
      runBaselineSigs: rotationNodeSignatures(snapshot.sections, baselineItems, { checkedIn: true }),
    }))
    const nodes = countNodes(result.sections.flatMap(section => section.children)).nodes
    showToast({ content: `Ran ${nodes} nodes in ${displayedRunMs(result)} ms.`, variant: 'success', duration: 2600 })
  }, [input, persist, runsByLoopId, sections, showToast, updateSession])

  return { ...session, runRotation, simulationDirty, staleNodeIds }
}
