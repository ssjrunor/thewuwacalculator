/*
  Author: Runor Ewhro
  description: readiness of the app's server: the hourly upkeep, and the checks each feature registers
               (platform/features/extensions.ts).
*/

import type { ApiEnv } from '../../../env.ts'
import { lastUpkeep } from '../../shared/status.ts'
import { featureReadyChecks, type Passes } from '../extensions.ts'

// the hourly upkeep is late after two missed runs
export const UPKEEP_LATE_MS = 2 * 3_600_000 + 10 * 60_000
// how long an isolate reuses a result, which limits the storage reads of a public route
const HELD_MS = 10_000
const TIMEOUT_MS = 5_000

interface Readiness { ok: boolean; checks: Record<string, boolean> }

const passes: Passes = async (name, check) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([check(), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), TIMEOUT_MS) })])
  } catch (error) {
    console.error('not ready', name, error)
    return false
  } finally {
    clearTimeout(timer)
  }
}

async function check(env: ApiEnv, now: number): Promise<Readiness> {
  const [upkeep, ...parts] = await Promise.all([
    // no run on record passes: the first run after the state's namespace is made has not happened
    passes('upkeep', async () => { const run = await lastUpkeep(env); return run === null || now - run.at < UPKEEP_LATE_MS }),
    ...featureReadyChecks().map((checks) => checks(env, passes)),
  ])
  const checks: Record<string, boolean> = Object.assign({}, ...parts, { upkeep })
  return { ok: Object.values(checks).every(Boolean), checks }
}

const readyCache = new WeakMap<D1Database, { at: number; result: Promise<Readiness> }>()

export function readiness(env: ApiEnv, now: number): Promise<Readiness> {
  const known = readyCache.get(env.DB)
  if (known && now - known.at < HELD_MS) return known.result
  const result = check(env, now)
  readyCache.set(env.DB, { at: now, result })
  return result
}
