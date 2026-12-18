/*
  Author: Runor Ewhro
  description: simulates the selected and compared saved rotations, and caches their results.
*/

import { useEffect, useMemo, useState } from 'react'
import type { SavedRotation } from '@/domain/entities/inventoryStorage'
import { useTstStr } from '@/shared/util/toastStore'
import {
  pendingSavedRotationDetails, prepareSavedRotationBatch, runPreparedSavedRotationBatch,
  runSavedRotationDetailBatch, savedRotationSummary, type SavedRotationComparisonResult,
} from './simulation'
import type { RunResult } from './runProgram'

const EMPTY_SAVED_COMPARISONS: ReadonlyMap<string, SavedRotationComparisonResult | null> = new Map()
const EMPTY_SAVED_RUNS: ReadonlyMap<string, RunResult | null> = new Map()

export function useSavedRotationRuns({
  entriesInLibrary, savedSelId, showSavedRotationList, needsSelectedDetail, compareIds, damageBasis,
}: {
  entriesInLibrary: readonly SavedRotation[]
  savedSelId: string | null
  showSavedRotationList: boolean
  needsSelectedDetail: boolean
  compareIds: readonly string[]
  damageBasis: Parameters<typeof savedRotationSummary>[1]
}) {
  const showToast = useTstStr(state => state.show)
  const [savedBatch, setSavedBatch] = useState<{
    key: string | null
    runs: ReadonlyMap<string, SavedRotationComparisonResult | null>
  }>(() => ({ key: null, runs: EMPTY_SAVED_COMPARISONS }))
  const [savedDetails, setSavedDetails] = useState<{
    key: string | null
    runs: ReadonlyMap<string, RunResult | null>
  }>({ key: null, runs: EMPTY_SAVED_RUNS })
  const savedBatchPlan = useMemo(
    () => prepareSavedRotationBatch(entriesInLibrary),
    [entriesInLibrary],
  )
  const savedBatchKey = savedBatchPlan.key
  const selectedSavedEntry = useMemo(
    () => entriesInLibrary.find((entry) => entry.id === savedSelId) ?? null,
    [entriesInLibrary, savedSelId],
  )
  // one detail batch supplies all consumers that need exact execution data
  const savedDetailIds = useMemo(() => {
    const ids = new Set(compareIds)
    if (needsSelectedDetail && selectedSavedEntry) {
      ids.add(selectedSavedEntry.id)
    }
    return [...ids]
  }, [compareIds, needsSelectedDetail, selectedSavedEntry])
  useEffect(() => {
    const wanted = new Set(savedDetailIds)
    let canceled = false
    queueMicrotask(() => {
      if (canceled) return
      setSavedDetails((current) => {
        if (current.key !== savedBatchKey) return current
        const kept = new Map([...current.runs].filter(([id]) => wanted.has(id)))
        return kept.size === current.runs.size ? current : { ...current, runs: kept }
      })
    })
    return () => { canceled = true }
  }, [savedBatchKey, savedDetailIds])
  const savedRunsById = savedBatch.key === savedBatchKey
    ? savedBatch.runs
    : EMPTY_SAVED_COMPARISONS
  // detail results are cached by saved entry and batch identity, so selection changes reuse completed simulations
  const savedDetailRuns = savedDetails.key === savedBatchKey
    ? savedDetails.runs
    : EMPTY_SAVED_RUNS
  const selectedSavedRun = useMemo(
    () => selectedSavedEntry
      ? savedDetailRuns.get(selectedSavedEntry.id) ?? null
      : null,
    [savedDetailRuns, selectedSavedEntry],
  )
  // exact node projections are limited to selected comparisons
  const compareRuns = useMemo(
    () => new Map(compareIds.map((id) => [id, savedDetailRuns.get(id) ?? null])),
    [compareIds, savedDetailRuns],
  )
  const savedSummariesById = useMemo(() => {
    const summaries = new Map<string, ReturnType<typeof savedRotationSummary>>()
    for (const [entryId, run] of savedRunsById) {
      if (run) summaries.set(entryId, savedRotationSummary(run, damageBasis))
    }
    return summaries
  }, [damageBasis, savedRunsById])
  const selectedSavedSummary = selectedSavedEntry
    ? savedSummariesById.get(selectedSavedEntry.id) ?? null
    : null
  useEffect(() => {
    if (!showSavedRotationList) return

    const controller = new AbortController()
    void runPreparedSavedRotationBatch(savedBatchPlan, { signal: controller.signal })
      .then((runs) => {
        if (!controller.signal.aborted) setSavedBatch({ key: savedBatchKey, runs })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        // clear batch state before reporting the error
        setSavedBatch({ key: savedBatchKey, runs: EMPTY_SAVED_COMPARISONS })
        showToast({
          content: error instanceof Error ? error.message : 'Could not load saved rotation data.',
          variant: 'error',
        })
      })

    return () => controller.abort()
  }, [savedBatchKey, savedBatchPlan, showSavedRotationList, showToast])

  useEffect(() => {
    if (!showSavedRotationList || savedDetailIds.length === 0) {
      return
    }
    // run only entries missing from the current deterministic detail cache
    const entries = pendingSavedRotationDetails(entriesInLibrary, savedDetailIds, savedDetailRuns)
    if (entries.length === 0) {
      return
    }
    const controller = new AbortController()
    void runSavedRotationDetailBatch(entries, { signal: controller.signal })
      .then((runs) => {
        if (controller.signal.aborted) {
          return
        }
        setSavedDetails((current) => {
          // discard cached details when the saved-rotation batch identity changes
          const kept = current.key === savedBatchKey ? current.runs : EMPTY_SAVED_RUNS
          const next = new Map(kept)
          for (const [id, run] of runs) {
            next.set(id, run)
          }
          return { key: savedBatchKey, runs: next }
        })
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) showToast({
          content: error instanceof Error ? error.message : 'Could not load saved rotation details.',
          variant: 'error',
        })
      })
    return () => controller.abort()
  }, [
    entriesInLibrary,
    savedBatchKey,
    savedDetailIds,
    savedDetailRuns,
    showSavedRotationList,
    showToast,
  ])

  return {
    selectedSavedEntry, selectedSavedSummary, selectedSavedRun, compareRuns, savedSummariesById,
    loading: savedBatch.key !== savedBatchKey,
  }
}
