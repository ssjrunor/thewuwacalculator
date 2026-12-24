/*
  Author: Runor Ewhro
  description: query keys (appKeys) and fetch options (appq) for the platform's reads: the viewer, the app's status,
               the inbox, sanctions, blocks and the viewer's images. every key starts with ['app']; a feature keys its
               own reads under its own prefix (the leaderboard's ['lb']).
*/

import { queryOptions } from '@tanstack/react-query'
import type { MeResponse } from '@/domain/app/api'
import { queryClient } from '@/shared/lib/queryClient'
import { appApi } from './api'
import { readLocal, writeLocal } from '@/shared/lib/localJson'
import { ServerError } from './client'

// how often a shown read that others change is polled
const LIVE_MS = 60_000

export const appKeys = {
  all: ['app'] as const,
  me: () => ['app', 'me'] as const,
  status: () => ['app', 'status'] as const,
  notifications: () => ['app', 'notifications'] as const,
  sanctions: () => ['app', 'sanctions'] as const,
  blocks: () => ['app', 'blocks'] as const,
  media: () => ['app', 'media'] as const,
}

// mark only these keys stale after a write; visible regions that read them refetch
export const invalidate = (...keys: ReadonlyArray<readonly unknown[]>) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))

// set once a browser has asked /api/lb/me after a 401 from /api/me (the session cookie's move)
const CARRIED = 'app.session.carried.v1'

export const appq = {
  // the signed-in viewer: null only after a 401, which means signed out; other failures retry
  me: () => queryOptions({
    queryKey: appKeys.me(),
    queryFn: (): Promise<MeResponse | null> => appApi.me().catch(async (error: unknown) => {
      if (!(error instanceof ServerError && error.status === 401)) throw error
      // a session cookie set on /api/lb is sent only to /api/lb; ask there once per browser
      if (readLocal(CARRIED, false)) return null
      const carried = await appApi.carryMe().catch((again: unknown) => {
        if (again instanceof ServerError && again.status === 401) return null
        throw again
      })
      writeLocal(CARRIED, true)
      return carried
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    // without a first response, retry every few seconds, because the chrome has nothing to render
    retry: (count, error) => !(error instanceof ServerError && (error.status < 500 || error.code === 'maintenance')) && (count < 2 || queryClient.getQueryData(appKeys.me()) === undefined),
    retryDelay: 3_000,
  }),
  // the app's status, polled each minute and on focus, apart from every other read, because it is answered while
  // their storage is down
  status: () => queryOptions({ queryKey: appKeys.status(), queryFn: () => appApi.status(), staleTime: LIVE_MS / 2, refetchInterval: LIVE_MS,
    refetchOnWindowFocus: true, retry: false }),
  notifications: () => queryOptions({ queryKey: appKeys.notifications(), queryFn: () => appApi.notifications(), staleTime: 0 }),
  sanctions: () => queryOptions({ queryKey: appKeys.sanctions(), queryFn: () => appApi.sanctions() }),
  blocks: () => queryOptions({ queryKey: appKeys.blocks(), queryFn: () => appApi.blocks() }),
  // poll an image under review each minute until staff decide it
  media: () => queryOptions({ queryKey: appKeys.media(), queryFn: () => appApi.myMedia(),
    refetchInterval: (query) => query.state.data?.media.some((m) => m.status === 'pending') ? LIVE_MS : false }),
}
