/*
  Author: Runor Ewhro
  description: the public read routes for boards, builds, players and the live ruleset, each edge-cached under its
               source's version (platform/http/cache.ts). an owner's view of their profile includes hidden builds and is not
               cached.
*/

import type { PulseResponse } from '@lb/contract/api'
import { json } from '../../../platform/http/envelope.ts'
import { cachedVersion, publicJson, versionSeconds } from '../../../platform/http/cache.ts'
import { liveRulesetId } from '../../db/rulesets.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { BOARD_CACHE_S, boardVersion, liveGate, read, activityVersion, boardsVersion, peopleVersion } from './versions.ts'
import { board, boardCounts, boardPins, boardSample, boardStats, boardView, boards, liveRuleset, requireLiveRuleset } from './boards.ts'
import { parseBoardQuery, parsePinRefs, parseResonator, parseSrFilter } from './params.ts'

// a pulse reuses the cached versions (VERSION_CACHE_S), and browsers do not cache it
const PULSE_CACHE_S = 5

async function getBoard(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S, () => board(context.env, query))
}

// a board's opening read (its first page, field, counts and sample), cached like each part
async function getBoardView(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S,
    () => boardView(context.env, query.resonator, query.limit))
}

async function getBoardCounts(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  const filter = parseSrFilter(context.url.searchParams)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardCounts(context.env, resonator, filter))
}

// the viewer's pinned players' places on this board. the query lists the pins, so signed-out pins (stored in the
// browser) work the same way, and each set of pins is cached separately
async function getBoardPins(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  const refs = parsePinRefs(context.url.searchParams)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardPins(context.env, resonator, refs))
}

async function getBoardStats(context: RouteContext): Promise<Response> {
  const resonator = parseResonator(context.params.resonatorId)
  return publicJson(read(context, `board:${resonator}`, boardVersion(context, resonator)), BOARD_CACHE_S, () => boardStats(context.env, resonator))
}

// the stat sample of the list under the board page's filters (team, weapon, server, sequence)
async function getBoardSample(context: RouteContext): Promise<Response> {
  const query = parseBoardQuery(context.params.resonatorId, context.url.searchParams)
  return publicJson(read(context, `board:${query.resonator}`, boardVersion(context, query.resonator)), BOARD_CACHE_S, () => boardSample(context.env, query))
}

async function getLiveRuleset(context: RouteContext): Promise<Response> {
  return publicJson(read(context, 'live', async () => (await liveRulesetId(context.env.DB)) ?? ''), BOARD_CACHE_S, () => liveRuleset(context.env.DB))
}

async function getBoards(context: RouteContext): Promise<Response> {
  await liveGate(context)
  return publicJson(read(context, 'boards', () => boardsVersion(context.env.DB)), BOARD_CACHE_S,
    async () => boards(context.env, await requireLiveRuleset(context.env.DB)))
}

// GET /pulse?board=: the versions behind the page's live reads (the boards index, the uploads, the board in view,
// names and looks, and the ruleset). the page polls it and refetches a read when its version changes; versions are
// reused per colo (cachedVersion), so most pulses read no storage
async function getPulse(context: RouteContext): Promise<Response> {
  const raw = context.url.searchParams.get('board')
  const resonator = raw ? parseResonator(raw) : null
  const seconds = versionSeconds(context.env)
  const [live, boardsAt, activityAt, peopleAt, boardAt] = await Promise.all([
    cachedVersion(context.ctx, 'live', seconds, async () => (await liveRulesetId(context.env.DB)) ?? ''),
    cachedVersion(context.ctx, 'boards', seconds, () => boardsVersion(context.env.DB)),
    cachedVersion(context.ctx, 'activity', seconds, () => activityVersion(context.env.DB)),
    cachedVersion(context.ctx, 'people', seconds, () => peopleVersion(context.env.DB)),
    resonator == null ? null : cachedVersion(context.ctx, `board:${resonator}`, seconds, boardVersion(context, resonator)),
  ])
  return json({ live, boards: boardsAt, activity: activityAt, people: peopleAt, board: boardAt } satisfies PulseResponse, { cacheSeconds: PULSE_CACHE_S })
}

export const routes: Route[] = [
  ['GET', '/boards', getBoards],
  ['GET', '/boards/:resonatorId', getBoard],
  ['GET', '/boards/:resonatorId/view', getBoardView],
  ['GET', '/boards/:resonatorId/stats', getBoardStats],
  ['GET', '/boards/:resonatorId/sample', getBoardSample],
  ['GET', '/boards/:resonatorId/counts', getBoardCounts],
  ['GET', '/boards/:resonatorId/pins', getBoardPins],
  ['GET', '/rulesets/live', getLiveRuleset],
  ['GET', '/pulse', getPulse],
]
