/*
  Author: Runor Ewhro
  description: public read routes: GET /boards, GET /boards/:resonatorId (a page
               at any offset), /counts, /stats and /pins, GET /builds/:id,
               /builds/:id/cells/:scenarioId and its /benchmarks, GET /builds/:id/player,
               GET /players/:uid, GET /activity and GET /rulesets/live. each is
               edge-cached under its source's version (lib/cache.ts): a board's
               counter for its pages, the person's counter for a profile. a
               uid's profile covers every build of the uids on its account
               (api/people.ts); an owner's view adds their hidden builds and is
               not cached. versions are reused for VERSION_CACHE_S, and checks
               that only decide whether a read is answered use a D1 replica.
*/

import { HttpError, json } from '../../lib/http.ts'
import { cachedVersion, clockJson, ownedOrPublicJson, publicJson, versionSeconds, type CachedRead } from '../../lib/cache.ts'
import { uidToText } from '../../lib/ids.ts'
import { unpackStats } from '../../lib/statsPack.ts'
import { getListedPlayer, getPlayer, isMasked, sessionHasUid } from '../../db/identity.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import { optionalSession } from '../auth/sessions.ts'
import { staffWith } from '../auth/staff.ts'
import { personOf } from '../people.ts'
import { buildViewOf, type BuildRef } from '../builds/lifecycle.ts'
import { boardOf } from '../stubs.ts'
import type { RouteContext } from '../router.ts'
import type { BuildView } from '../../board/reads.ts'
import type { PulseResponse } from '@lb/contract/api'
import {
  activity, activityVersion, board, boardCounts, boardView, boardPins, boardSample, boards, boardStats, boardsVersion, buildDetail, cellDetail, liveRuleset, parseBoardQuery, parseResonator,
  parsePinRefs, parseSrFilter, playerProfile, profileVersion, requireLiveRuleset,
} from './queries.ts'
import { cellBenchmarks } from './benchmarks.ts'

const BOARD_CACHE_S = 120
// a pulse is answered from the versions' own reuse (VERSION_CACHE_S); browsers do not cache it
const PULSE_CACHE_S = 5
const DETAIL_CACHE_S = 600
const ACTIVITY_CACHE_S = 30
const ACTIVITY_LIMIT = 200

// a cached read whose version is asked of its source at most once per VERSION_CACHE_S (cachedVersion), under `key`
const read = (context: RouteContext, key: string, version: CachedRead['version']): CachedRead => ({ url: context.url, ctx: context.ctx,
  version: () => cachedVersion(context.ctx, key, versionSeconds(context.env), version) })
const boardVersion = (context: RouteContext, resonator: number) => () => boardOf(context.env, resonator).ver(resonator)

// the live ruleset for deciding whether there are boards at all, reused like a version. what a response is made of
// reads it again (requireLiveRuleset), so a response is never older than the version it is cached under
async function liveGate(context: RouteContext): Promise<void> {
  if (!await cachedVersion(context.ctx, 'live', versionSeconds(context.env), async () => (await liveRulesetId(context.env.LB)) ?? '')) {
    throw new HttpError('not_found', 'no boards yet')
  }
}

// the nearest D1 read replica for checks that only decide whether a read is answered (a listed player, a person's
// uids): replicas trail the primary by a moment, and anything a response is made of is read from the primary
const replica = (env: RouteContext['env']): D1Database =>
  (typeof env.LB.withSession === 'function' ? env.LB.withSession('first-unconstrained') : env.LB) as unknown as D1Database

const notAvailable = () => new HttpError('not_found', "couldn't find that player")
const personKey = (person: { accountId: string | null; uids: string[] }) => `profile:${person.accountId ?? ''}:${person.uids.join(',')}`

export async function getBoard(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S, () => board(context.env, query))
}

// a board as it opens in one read (its first page, field, counts and sample), cached like each of them
export async function getBoardView(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S,
    () => boardView(context.env, query.resonator, query.limit))
}

export async function getBoardCounts(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  const filter = parseSrFilter(context.url.searchParams)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardCounts(context.env, resonator, filter))
}

// where the viewer's pinned players stand on this board, for the board page's pinned strip. the pins are sent in the
// query, so signed-out pins (stored in the browser) read the same way, and each set of pins is cached on its own
export async function getBoardPins(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  const refs = parsePinRefs(context.url.searchParams)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardPins(context.env, resonator, refs))
}

export async function getBoardStats(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardStats(context.env, resonator))
}

// the stat sample of the list as the board page filters it (team, weapon, server, sequence)
export async function getBoardSample(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S, () => boardSample(context.env, query))
}

// whether the request comes from a session that has this uid (held, or linked to its account)
export async function viewerOwns(context: RouteContext, uid: string): Promise<boolean> {
  const session = await optionalSession(context)
  return session ? sessionHasUid(context.env.LB, session, uid) : false
}

// returns a build the viewer may open: a kept, verified build, not hidden, with a listed player, or any kept build of
// the viewer's own; staff also open unverified ones. `shared` is whether anyone may open it, so its response may be
// cached
export async function visibleBuild(context: RouteContext): Promise<{ ref: BuildRef; view: BuildView; own: boolean; shared: boolean; uid: string }> {
  const found = await buildViewOf(context.env, context.params.id)
  if (!found || found.view.row.state !== 'active') throw new HttpError('not_found', "this build isn't available")
  const uid = uidToText(found.view.row.uid)
  const own = await viewerOwns(context, uid)
  if (!own && (found.view.row.ownerHidden || !await getListedPlayer(replica(context.env), uid))) throw new HttpError('not_found', "this build isn't available")
  if (!own && !found.view.row.verified && !await staffWith(context, 'reports.review')) throw new HttpError('not_found', "this build isn't available")
  return { ...found, own, shared: !own && found.view.row.verified, uid }
}

export async function getBuildDetail(context: RouteContext): Promise<Response> {
  const { ref, view, own, shared } = await visibleBuild(context)
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => buildDetail(context.env, ref.resonator, ref.id, view, own))
}

// one cell's input and damage split for the app's cell card
export async function getCellDetail(context: RouteContext): Promise<Response> {
  const { ref, view, shared } = await visibleBuild(context)
  if (!view.row.rulesetId) throw new HttpError('not_found', 'no boards yet')
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => cellDetail(context.env, ref.resonator, ref.id, view.row.rulesetId!, context.params.scenarioId, view.row.detailId))
}

// one cell's 100% and 200% benchmark builds beside the build, for the board's stat and dpr readout
export async function getCellBenchmarks(context: RouteContext): Promise<Response> {
  const { ref, view, shared } = await visibleBuild(context)
  if (!view.row.rulesetId) throw new HttpError('not_found', 'no boards yet')
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => cellBenchmarks(context.env, ref.resonator, ref.id, view.row.rulesetId!, context.params.scenarioId, view.row.detailId, view.row.seq,
      view.row.stats ? unpackStats(view.row.stats).energyRegen : null))
}

export async function getLiveRuleset(context: RouteContext): Promise<Response> {
  return publicJson(read(context, 'live', async () => (await liveRulesetId(context.env.LB)) ?? ''), BOARD_CACHE_S, () => liveRuleset(context.env.LB))
}

export async function getBoards(context: RouteContext): Promise<Response> {
  await liveGate(context)
  return publicJson(read(context, 'boards', () => boardsVersion(context.env.LB)), BOARD_CACHE_S,
    async () => boards(context.env, await requireLiveRuleset(context.env.LB)))
}

// a public profile by uid; hidden uids are not looked up by their digits, so a hidden uid cannot be probed, and
// anonymous profiles return only to their owner
export async function getPlayerProfile(context: RouteContext): Promise<Response> {
  const { env, params } = context
  if (!/^\d{9}$/.test(params.uid)) throw new HttpError('bad_request', 'a UID has 9 digits')
  await liveGate(context)
  const player = await getListedPlayer(replica(env), params.uid)
  if (!player) throw notAvailable()
  if (player.hide_uid || isMasked(player)) {
    // the uid's owner reads their own profile without the hidden and anonymous checks, and that response is not
    // cached
    if (!await viewerOwns(context, params.uid)) throw notAvailable()
    const own = await getListedPlayer(env.LB, params.uid)
    if (!own) throw notAvailable()
    return json(await playerProfile(env, await requireLiveRuleset(env.LB), own, true, await personOf(env.LB, own.uid, { own: true })))
  }
  const person = await personOf(replica(env), player.uid)
  // the response is made from the primary, which also checks again that the profile is public
  return publicJson(read(context, personKey(person), () => profileVersion(env.LB, person)), BOARD_CACHE_S, async () => {
    const fresh = await getListedPlayer(env.LB, params.uid)
    if (!fresh || fresh.hide_uid || isMasked(fresh)) throw notAvailable()
    return playerProfile(env, await requireLiveRuleset(env.LB), fresh, true, await personOf(env.LB, fresh.uid))
  })
}

// the profile of a build's owner; reaches players with hidden uids, but not anonymous players
export async function getBuildPlayer(context: RouteContext): Promise<Response> {
  const { env } = context
  await liveGate(context)
  const { own, uid } = await visibleBuild(context)
  const player = await getPlayer(replica(env), uid)
  if (!player || (isMasked(player) && !own)) throw notAvailable()
  const person = await personOf(replica(env), uid, { own })
  // the response is made from the primary, which also checks again that a viewer other than the owner may see it
  return ownedOrPublicJson(read(context, personKey(person), () => profileVersion(env.LB, person)), own, BOARD_CACHE_S, async () => {
    const fresh = await getPlayer(env.LB, uid)
    if (!fresh || (isMasked(fresh) && !own)) throw notAvailable()
    return playerProfile(env, await requireLiveRuleset(env.LB), fresh, fresh.hide_uid !== 1, await personOf(env.LB, uid, { own }))
  })
}

export async function getActivity(context: RouteContext): Promise<Response> {
  await liveGate(context)
  const raw = context.url.searchParams.get('limit')
  const limit = raw == null ? 20 : Number(raw)
  if (!Number.isInteger(limit) || limit < 1 || limit > ACTIVITY_LIMIT) throw new HttpError('bad_request', `limit is 1 to ${ACTIVITY_LIMIT}`)
  // `from`: the first moment the page shows, for its per-board counts (a local midnight, so one url a day per zone)
  const rawFrom = context.url.searchParams.get('from')
  const from = rawFrom == null ? undefined : Number(rawFrom)
  if (from !== undefined && !Number.isSafeInteger(from)) throw new HttpError('bad_request', 'from is a time in milliseconds')
  return clockJson(context, 15_000, ACTIVITY_CACHE_S, async () => activity(context.env, await requireLiveRuleset(context.env.LB), limit, Date.now(), from))
}

// GET /pulse?board=: the versions behind the page's live reads (the boards index, the uploads, the board in view and
// the ruleset), which the page polls; a read refetches only when its version changes. every version is reused per
// colo like any cached read's (cachedVersion), so a pulse reaches no storage most of the time
export async function getPulse(context: RouteContext): Promise<Response> {
  const raw = context.url.searchParams.get('board')
  const resonator = raw ? parseResonator(raw) : null
  const seconds = versionSeconds(context.env)
  const [live, boardsAt, activityAt, boardAt] = await Promise.all([
    cachedVersion(context.ctx, 'live', seconds, async () => (await liveRulesetId(context.env.LB)) ?? ''),
    cachedVersion(context.ctx, 'boards', seconds, () => boardsVersion(context.env.LB)),
    cachedVersion(context.ctx, 'activity', seconds, () => activityVersion(context.env.LB)),
    resonator == null ? null : cachedVersion(context.ctx, `board:${resonator}`, seconds, boardVersion(context, resonator)),
  ])
  return json({ live, boards: boardsAt, activity: activityAt, board: boardAt } satisfies PulseResponse, { cacheSeconds: PULSE_CACHE_S })
}
