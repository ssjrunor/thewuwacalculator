/*
  Author: Runor Ewhro
  description: loads an opened build: its detail, a cell's input, and the card drawn for a cell or for the submitted
               build, cached as computed reads.
*/

import { useQuery } from '@tanstack/react-query'
import type { BuildDetailResponse, CellDetailResponse, ScenarioCell } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbKeys, lbq, loadCellDetail } from '../core/api/queries'
import { errorText } from '../core/errors'
import { CardBuildError, loadCardBuild, loadPendingCard, type CardBuild } from './cardBuild'

// a build's detail, and a picked scenario's, from the query cache: one read shared by every view of the build
export const loadDetail = (buildId: string): Promise<BuildDetailResponse> => queryClient.fetchQuery(lbq.build(buildId))

const isBest = (d: BuildDetailResponse, cell: ScenarioCell) => cell.scenario.id === d.best?.scenario.id

// one cell's input and damage split; the build detail includes the best cell's, and other cells are fetched
export function loadCell(d: BuildDetailResponse, cell: ScenarioCell): Promise<{ input: CellDetailResponse['input']; contribution: CellDetailResponse['contribution'] }> {
  if (isBest(d, cell) && d.scoredInput) return Promise.resolve({ input: d.scoredInput, contribution: d.bestContribution ?? null })
  return loadCellDetail(d.buildId, cell.scenario.id)
}

// the card for one cell, or the submitted build alone before any score
export function loadCard(d: BuildDetailResponse, cell: ScenarioCell | null): Promise<CardBuild> {
  if (!cell) return loadPendingCard(d)
  return loadCell(d, cell).then(({ input }) => loadCardBuild(d, cell, input))
}

// an opened build's computed values (its card, a cell's split), in the query cache under its key (the build first,
// lbKeys.computed), so a new score for the build drops them
export function useComputed<T>(key: string | null, load: () => Promise<T>): { value: T | null; error: string | null } {
  const read = useQuery({ queryKey: lbKeys.computed(key ?? ''), queryFn: load, enabled: key != null, staleTime: Infinity, gcTime: 60_000,
    retry: false, structuralSharing: false })
  if (key == null) return { value: null, error: null }
  const error = read.error
  return { value: read.data ?? null, error: error ? error instanceof CardBuildError ? error.message : errorText(error) : null }
}
