/*
  Author: Runor Ewhro
  description: refuses requests by the service's mode (platform/shared/status.ts): writes while it is read-only, and everything
               while it is closed, by the notice covering the route's part (a feature's routes, or the app's own). staff
               who manage the service pass in every mode.
*/

import { HttpError } from './envelope.ts'
import type { ServicePart } from '@app/contract/api'
import type { RouteContext } from './router.ts'
import { activeNotices, retryAfter, serviceRecord } from '../shared/status.ts'
import { requestScope } from '../shared/requestScope.ts'
import { staffWith } from '../auth/staff.ts'

// public routes outside the mode: the state itself and the health checks
const ALWAYS = new Set(['/status', '/healthz', '/readyz'])

// throws a 503 for a request the mode refuses. staff routes pass, because each checks its own permission
export async function gate(context: RouteContext, path: string, writes: boolean, part: ServicePart | null): Promise<void> {
  if (ALWAYS.has(path)) return
  const [notice] = activeNotices(await serviceRecord(context.env, context.now), context.now, part)
  if (!notice || notice.mode === 'open') return
  // sessions are not extended during a window
  requestScope().readOnly = true
  if (path.startsWith('/admin/') || (notice.mode === 'read_only' && !writes)) return
  if (await staffWith(context, 'service.manage').catch(() => null)) return
  throw new HttpError('maintenance', notice.message, { retryAfter: retryAfter(notice, context.now) })
}
