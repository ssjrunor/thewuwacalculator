/*
  Author: Runor Ewhro
  description: every read from the app's server, for refetching them together: the platform's (['app']) and each
               feature's, which the feature adds by its key root (the leaderboard's ['lb']) when it loads.
*/

import { queryClient } from '@/shared/lib/queryClient'
import { appKeys } from './queries'

const roots: Array<readonly unknown[]> = [appKeys.all]

// a feature's key root, so its reads refetch with the app's
export function addFeatureReads(root: readonly unknown[]) {
  if (!roots.some((known) => known[0] === root[0])) roots.push(root)
}

// marks every read from the server stale: visible regions refetch at once, the rest when next shown
export const invalidateServerReads = () => Promise.all(roots.map((queryKey) => queryClient.invalidateQueries({ queryKey })))

// the viewer's private reads, refetched when the viewer's account or uids change: the platform's, and those features add
const viewerReads: Array<readonly unknown[]> = [appKeys.sanctions(), appKeys.media(), appKeys.notifications()]

export function addViewerReads(...keys: Array<readonly unknown[]>) {
  for (const key of keys) if (!viewerReads.some((known) => JSON.stringify(known) === JSON.stringify(key))) viewerReads.push(key)
}

export const invalidateViewerReads = () => Promise.all(viewerReads.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
