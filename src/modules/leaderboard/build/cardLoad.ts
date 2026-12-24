/*
  Author: Runor Ewhro
  description: loads build details, scenario inputs and showcase cards.
*/

import { useQuery } from '@tanstack/react-query'
import type { BuildDetailResponse, CellDetailResponse, ScenarioCell } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbKeys, lbq, loadCellDetail } from '../core/api/queries'
import { errorText } from '@/application/server/errors'
import { CardBuildError, loadCardBuild, loadPendingCard, type CardBuild } from './cardBuild'

// share cached build and scenario details across views
export const loadDetail = (buildId: string): Promise<BuildDetailResponse> => queryClient.fetchQuery(lbq.build(buildId))

const isBest = (d: BuildDetailResponse, cell: ScenarioCell) => cell.scenario.id === d.best?.scenario.id

// reuse the best cell from build details and request other cells on demand
export function loadCell(d: BuildDetailResponse, cell: ScenarioCell): Promise<{ input: CellDetailResponse['input']; contribution: CellDetailResponse['contribution'] }> {
  if (isBest(d, cell) && d.scoredInput) return Promise.resolve({ input: d.scoredInput, contribution: d.bestContribution ?? null })
  return loadCellDetail(d.buildId, cell.scenario.id)
}

// fall back to the submitted build until scoring completes
export function loadCard(d: BuildDetailResponse, cell: ScenarioCell | null): Promise<CardBuild> {
  if (!cell) return loadPendingCard(d)
  return loadCell(d, cell).then(({ input }) => loadCardBuild(d, cell, input))
}

// group computed cards and damage breakdowns by build ID for invalidation after scoring
export function useComputed<T>(key: string | null, load: () => Promise<T>): { value: T | null; error: string | null } {
  const read = useQuery({ queryKey: lbKeys.computed(key ?? ''), queryFn: load, enabled: key != null, staleTime: Infinity, gcTime: 60_000,
    retry: false, structuralSharing: false })
  if (key == null) return { value: null, error: null }
  const error = read.error
  return { value: read.data ?? null, error: error ? error instanceof CardBuildError ? error.message : errorText(error) : null }
}
