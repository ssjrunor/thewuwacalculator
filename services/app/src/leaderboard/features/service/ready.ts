/*
  Author: Runor Ewhro
  description: the leaderboard's readiness checks, run by the app's /readyz (platform/features/service/ready.ts): D1
               with a live ruleset, a registry shard, and R2.
*/

import type { ApiEnv } from '../../../env.ts'
import type { Passes } from '../../../platform/features/extensions.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import { rulesetKey } from '../../shared/r2.ts'
import { shardStub } from '../../shared/stubs.ts'

export async function readyChecks(env: ApiEnv, passes: Passes): Promise<Record<string, boolean>> {
  let live: string | null = null
  const database = await passes('database', async () => { live = await liveRulesetId(env.DB); return live !== null })
  const [cards, storage] = await Promise.all([
    passes('cards', async () => { await shardStub(env, 0).stuckPending(0, 0, 1); return true }),
    // without the ruleset's id, any answer from the bucket passes
    passes('storage', async () => live === null ? (await env.LB_DATA.head('storage-check'), true)
      : await env.LB_DATA.head(rulesetKey(live, 'manifest.json')) !== null),
  ])
  return { database, cards, storage }
}
