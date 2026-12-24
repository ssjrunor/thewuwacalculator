/*
  Author: Runor Ewhro
  description: configures the shared TanStack Query cache and retry policy.
*/

import { QueryClient } from '@tanstack/react-query'
import { shareKeepingTiming, watchQueryTiming } from './requestTiming'

// the status of a service error response; 4xx errors are the caller's and are not retried
const statusOf = (error: unknown): number | null =>
  typeof error === 'object' && error != null && typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : null

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // fresh time of a response; a remounted view (tab switch, back press) shows it without a refetch
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      // wait for maintenance to end and retry transient failures up to twice with increasing delays
      retry: (count, error) => {
        if ((error as { code?: unknown } | null)?.code === 'maintenance') return false
        const status = statusOf(error)
        return (status == null || status >= 500) && count < 2
      },
      retryDelay: (count) => Math.min(8_000, 1_000 * 2 ** count),
      // default structural sharing that preserves each response's timing for the timing logs
      structuralSharing: shareKeepingTiming,
    },
  },
})

// dev (or localStorage lb.timing = 1): one console line per read, from request to render
watchQueryTiming(queryClient.getQueryCache())
