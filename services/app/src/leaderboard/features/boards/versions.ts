/*
  Author: Runor Ewhro
  description: the versions that public reads are cached under (platform/http/cache.ts): board counters, D1's change counters,
               and the live ruleset, each read from its source at most once per VERSION_CACHE_S.
*/

import { HttpError } from '../../../platform/http/envelope.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import { boardOf } from '../../shared/stubs.ts'
import { type CachedRead, cachedVersion, versionSeconds } from '../../../platform/http/cache.ts'
import type { RouteContext } from '../../../platform/http/router.ts'

// a change counter updated by triggers (totals, migrations/0001_init.sql): each write to its table adds one,
// independent of the order of the boards' outboxes
const changes = async (db: D1Database, key: string): Promise<string> =>
  String((await db.prepare('SELECT n FROM totals WHERE key = ?').bind(key).first<{ n: number }>())?.n ?? 0)

// the version of the boards index: its count of writes to board summaries
export const boardsVersion = (db: D1Database): Promise<string> => changes(db, 'boards_changes')

// the version of the uploads list and its strip: its count of writes to the uploads
export const activityVersion = (db: D1Database): Promise<string> => changes(db, 'uploads_changes')

// the version of names and looks: the count of changes to how people show
export const peopleVersion = (db: D1Database): Promise<string> => changes(db, 'people_changes')

export const BOARD_CACHE_S = 120

// a cached read under `key`, whose version is read from its source at most once per VERSION_CACHE_S (cachedVersion)
export const read = (context: RouteContext, key: string, version: CachedRead['version']): CachedRead => ({ url: context.url, ctx: context.ctx,
  version: () => cachedVersion(context.ctx, key, versionSeconds(context.env), version) })

export const boardVersion = (context: RouteContext, resonator: number) => () => boardOf(context.env, resonator).ver(resonator)

// the live ruleset for checking whether boards exist, reused like a version; response data reads it from the source
// (requireLiveRuleset), so a response is at least as new as its version
export async function liveGate(context: RouteContext): Promise<void> {
  if (!await cachedVersion(context.ctx, 'live', versionSeconds(context.env), async () => (await liveRulesetId(context.env.DB)) ?? '')) {
    throw new HttpError('not_found', 'no boards yet')
  }
}
