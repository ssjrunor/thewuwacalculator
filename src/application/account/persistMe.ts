/*
  Author: Runor Ewhro
  description: stores the viewer's last /me in localStorage for a day, so the header renders it on every page while
               the live one loads. a curator's acting session is never stored as this browser's viewer.
*/

import { queryClient } from '@/shared/lib/queryClient'
import { readLocal, writeLocal } from '@/shared/lib/localJson'
import { appKeys } from '@/application/server/queries'

const ME_KEY = 'app.me.v1'
// maximum age of a stored response; older ones are dropped
const KEEP_MS = 24 * 3600_000

interface Kept { data: unknown; at: number }

let restored = false

// restores the stored /me (once, before the header first renders) and starts storing each new one
export function restoreMe(): void {
  if (restored || typeof window === 'undefined') return
  restored = true
  const kept = readLocal<Kept | null>(ME_KEY, null)
  // restore with the stored time, which is past its fresh time, so the query refetches on mount
  if (kept && Date.now() - kept.at < KEEP_MS && queryClient.getQueryData(appKeys.me()) === undefined) {
    queryClient.setQueryData(appKeys.me(), kept.data, { updatedAt: kept.at })
  }
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success' || event.query.queryKey[0] !== 'app' || event.query.queryKey[1] !== 'me') return
    const data = event.query.state.data as { acting?: unknown } | null
    if (data?.acting) return
    writeLocal(ME_KEY, { data, at: event.query.state.dataUpdatedAt } satisfies Kept)
  })
}
