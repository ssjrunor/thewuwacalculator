/*
  Author: Runor Ewhro
  description: GET /activity (the strip) and GET /activity/rows (one page of the list), cached by the clock except for
               the viewer's own list.
*/

import type { ActivityRowsResponse } from '@lb/contract/api'
import { HttpError, json } from '../../../platform/http/envelope.ts'
import { clockJson } from '../../../platform/http/cache.ts'
import { sessionUids } from '../../../platform/db/identity.ts'
import { optionalSession } from '../../../platform/auth/sessions.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { liveGate } from '../boards/versions.ts'
import { ACTIVITY_PAGE_MAX, activity, activityRows, parseActivityCursor } from './activity.ts'
import { parsePinRefs } from '../boards/params.ts'
import { requireLiveRuleset } from '../boards/boards.ts'

const ACTIVITY_CACHE_S = 30

const ACTIVITY_LIMIT = 200

// the most boards one activity filter can list
const ACTIVITY_BOARDS_MAX = 200

// one page of the activity list under its filters (ActivityRowsQuery): a day, a rank, pins, the viewer's own, or a
// search. the viewer's own list reads the session and is not cached
async function getActivityRows(context: RouteContext): Promise<Response> {
  await liveGate(context)
  const params = context.url.searchParams
  const num = (name: string) => {
    const raw = params.get(name)
    if (raw == null) return null
    const value = Number(raw)
    if (!Number.isSafeInteger(value)) throw new HttpError('bad_request', `${name} is a whole number`)
    return value
  }
  const limit = num('limit') ?? 50
  if (limit < 1 || limit > ACTIVITY_PAGE_MAX) throw new HttpError('bad_request', `limit is 1 to ${ACTIVITY_PAGE_MAX}`)
  const rank = num('rank')
  if (rank != null && rank !== 1 && rank !== 10) throw new HttpError('bad_request', 'rank is 1 or 10')
  const boardList = (name: string) => {
    const ids = [...new Set((params.get(name) ?? '').split(',').filter(Boolean))]
    if (ids.length > ACTIVITY_BOARDS_MAX || ids.some((id) => !/^\d{1,9}$/.test(id))) throw new HttpError('bad_request', `bad ${name}`)
    return ids
  }
  const name = (params.get('q') ?? '').trim().slice(0, 40)
  const mine = params.get('mine') === '1'
  const filter = {
    start: num('start'), end: num('end'), rank: rank as 1 | 10 | null, own: null as string[] | null,
    pins: params.get('pins') === '1' ? { boards: boardList('boards'), ...parsePinRefs(params) } : null,
    search: name || params.has('qb') ? { name, boards: boardList('qb') } : null,
    cursor: params.get('cursor') ? parseActivityCursor(params.get('cursor')!) : null,
  }
  const produce = async (): Promise<ActivityRowsResponse> => {
    const rulesetId = await requireLiveRuleset(context.env.DB)
    return { rulesetId, ...await activityRows(context.env, rulesetId, filter, limit) }
  }
  if (!mine) return clockJson(context, 15_000, ACTIVITY_CACHE_S, produce)
  const session = await optionalSession(context)
  filter.own = session ? (await sessionUids(context.env.DB, session, context.now)).map((row) => row.uid) : []
  return json(await produce())
}

async function getActivity(context: RouteContext): Promise<Response> {
  await liveGate(context)
  const raw = context.url.searchParams.get('limit')
  const limit = raw == null ? 20 : Number(raw)
  if (!Number.isInteger(limit) || limit < 1 || limit > ACTIVITY_LIMIT) throw new HttpError('bad_request', `limit is 1 to ${ACTIVITY_LIMIT}`)
  // `from`: the first moment the page shows, for its per-board counts (a local midnight, which gives one cacheable url
  // a day per zone)
  const rawFrom = context.url.searchParams.get('from')
  const from = rawFrom == null ? undefined : Number(rawFrom)
  if (from !== undefined && !Number.isSafeInteger(from)) throw new HttpError('bad_request', 'from is a time in milliseconds')
  return clockJson(context, 15_000, ACTIVITY_CACHE_S, async () => activity(context.env, await requireLiveRuleset(context.env.DB), limit, Date.now(), from))
}

export const routes: Route[] = [
  ['GET', '/activity', getActivity],
  ['GET', '/activity/rows', getActivityRows],
]
