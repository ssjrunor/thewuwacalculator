/*
  Author: Runor Ewhro
  description: account follows (the app's pins), the upload feed from them, and a player's follower count and the
               viewer's relation to them. players are referenced by uid, or by a build when the uid is hidden.
*/

import type { FeedResponse, FollowImportRequest, FollowsResponse, PlayerSocialResponse } from '@lb/contract/api'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { getAccount } from '../../../platform/db/accounts.ts'
import { getPlayer, sessionHasUid, type PlayerRow } from '../../../platform/db/identity.ts'
import { FOLLOW_CAP, followCount, followedBoards, followedPlayers, followerCount, followsAny, followStatement, freshInFeed, setFeedSeenStatement, unfollowStatement, type FollowKind } from '../../db/social.ts'
import { blocks, isUid, playerByRef, toRef, uidForRemoval } from '../../../platform/db/people.ts'
import type { ApiEnv } from '../../../env.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { formsOf } from '../people/crossBoard.ts'
import { optionalSession, requireAccount } from '../../../platform/auth/sessions.ts'
import { personOf } from '../../../platform/features/account/people.ts'
import { rateLimit } from '../../../platform/http/rateLimit.ts'
import { privacyOf } from '../../../platform/features/documents/documents.ts'
import { followFeed } from '../activity/activity.ts'
import { requireLiveRuleset } from '../boards/boards.ts'

const FEED_LIMIT = 100
const isResonatorId = (value: string) => /^\d{4,6}$/.test(value)

async function follows(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, accountId: string): Promise<FollowsResponse> {
  const [rows, boards] = await Promise.all([followedPlayers(env.DB, accountId), followedBoards(env.DB, accountId)])
  const players = rows.map((row) => ({ row, listed: JSON.parse(row.listed) as string[] }))
  const form = await formsOf(env, players.flatMap((player) => player.listed))
  return { boards, players: players.map(({ row, listed }) => ({ ...toRef(row), buildId: row.ref_build!, faces: listed.map((id) => form(id)!) })) }
}

// the listed player a ref identifies, or a 404
async function playerOr404(db: D1Database, ref: string): Promise<PlayerRow> {
  const player = await playerByRef(db, ref)
  if (!player) throw new HttpError('not_found', "couldn't find that player")
  return player
}

async function underCap(db: D1Database, accountId: string, kind: FollowKind): Promise<void> {
  if (await followCount(db, accountId, kind) >= FOLLOW_CAP) throw new HttpError('bad_request', `your pinned ${kind}s are full (${FOLLOW_CAP})`)
}

// GET /follows
async function listFollows(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  return json(await follows(context.env, session.accountId))
}

// PUT /follows/players/:ref
async function followPlayer(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const player = await playerOr404(db, context.params.ref)
  if (await sessionHasUid(db, session, player.uid)) throw new HttpError('bad_request', "that's you (^_^;)")
  await underCap(db, session.accountId, 'player')
  await followStatement(db, session.accountId, 'player', player.uid, context.now).run()
  return json(await follows(context.env, session.accountId))
}

// DELETE /follows/players/:ref: unpins the person under any of their uids; always returns success, which reveals
// nothing about a uid
async function unfollowPlayer(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const uid = await uidForRemoval(db, context.params.ref)
  if (uid) {
    const { uids } = await personOf(db, uid, { own: true })
    await db.batch(uids.map((each) => unfollowStatement(db, session.accountId, 'player', each)))
  }
  return json(await follows(context.env, session.accountId))
}

// PUT /follows/boards/:resonatorId
async function followBoard(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const { resonatorId } = context.params
  if (!isResonatorId(resonatorId)) throw new HttpError('not_found', 'no board for that resonator')
  await underCap(db, session.accountId, 'board')
  await followStatement(db, session.accountId, 'board', resonatorId, context.now).run()
  return json(await follows(context.env, session.accountId))
}

// DELETE /follows/boards/:resonatorId
async function unfollowBoard(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await unfollowStatement(context.env.DB, session.accountId, 'board', context.params.resonatorId).run()
  return json(await follows(context.env, session.accountId))
}

// POST /follows/import: merges the app's local pins, without unlisted players and pins past the cap; returns the
// account's follows after the merge
async function importFollows(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await rateLimit(context.env.SUBMIT_LIMIT, `follow-import:${session.accountId}`)
  const db = context.env.DB
  const body = await readJsonBody<FollowImportRequest>(context.request, 65_536)
  const boards = (Array.isArray(body.boards) ? body.boards : []).filter((id): id is string => typeof id === 'string' && isResonatorId(id))
  const refs = (Array.isArray(body.players) ? body.players : []).flatMap((pin) => {
    const ref = typeof pin?.uid === 'string' && isUid(pin.uid) ? pin.uid : typeof pin?.buildId === 'string' ? pin.buildId : null
    return ref ? [ref] : []
  })
  if (boards.length > FOLLOW_CAP || refs.length > FOLLOW_CAP) throw new HttpError('bad_request', `up to ${FOLLOW_CAP} players and ${FOLLOW_CAP} boards at a time`)
  const players = await Promise.all(refs.map((ref) => playerByRef(db, ref)))
  const owned = await Promise.all(players.map((player) => player ? sessionHasUid(db, session, player.uid) : true))
  const uids = [...new Set(players.filter((player, index): player is PlayerRow => player != null && !owned[index]).map((player) => player.uid))]
  const [haveBoards, havePlayers] = await Promise.all([followCount(db, session.accountId, 'board'), followCount(db, session.accountId, 'player')])
  const statements = [
    ...[...new Set(boards)].slice(0, Math.max(0, FOLLOW_CAP - haveBoards)).map((id) => followStatement(db, session.accountId, 'board', id, context.now)),
    ...uids.slice(0, Math.max(0, FOLLOW_CAP - havePlayers)).map((uid) => followStatement(db, session.accountId, 'player', uid, context.now)),
  ]
  if (statements.length) await db.batch(statements)
  return json(await follows(context.env, session.accountId))
}

// GET /players/:ref/social: a person's followers across their uids, and whether the viewer follows or blocks them. a
// player with a hidden uid is requested by one of their builds, or by uid in their own session
async function playerSocial(context: RouteContext): Promise<Response> {
  const db = context.env.DB
  const { ref } = context.params
  const session = await optionalSession(context)
  const own = session && isUid(ref) ? await sessionHasUid(db, session, ref) : false
  const player = own ? await getPlayer(db, ref) : await playerOr404(db, ref)
  if (!player) throw new HttpError('not_found', "couldn't find that player")
  const viewer = session?.accountId ?? null
  const person = await personOf(db, player.uid, { own })
  const [followers, following, blocked, privacy] = await Promise.all([followerCount(db, person.uids),
    viewer ? followsAny(db, viewer, person.uids) : false, viewer ? blocks(db, viewer, person.accountId) : false,
    own ? null : privacyOf(db, person.accountId)])
  // omit the follower count when the player made it private
  const body: PlayerSocialResponse = { followers: privacy && !privacy.followers ? null : followers, following, blocked }
  return json(body)
}

// GET /feed: uploads from the players and boards the account follows, newest first, with the number added since its
// last read
async function getFeed(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const rulesetId = await requireLiveRuleset(db)
  const account = (await getAccount(db, session.accountId))!
  const seenAt = account.feed_seen_at
  const [rows, fresh] = await Promise.all([followFeed(context.env, rulesetId, session.accountId, FEED_LIMIT),
    freshInFeed(db, session.accountId, seenAt ?? account.created_at)])
  const body: FeedResponse = { rulesetId, rows, seenAt, fresh }
  return json(body)
}

// POST /feed/seen: marks the feed as read
async function markFeedSeen(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await setFeedSeenStatement(context.env.DB, session.accountId, context.now).run()
  return json({ ok: true })
}

export const routes: Route[] = [
  ['GET', '/follows', listFollows],
  ['POST', '/follows/import', importFollows],
  ['PUT', '/follows/players/:ref', followPlayer],
  ['DELETE', '/follows/players/:ref', unfollowPlayer],
  ['PUT', '/follows/boards/:resonatorId', followBoard],
  ['DELETE', '/follows/boards/:resonatorId', unfollowBoard],
  ['GET', '/feed', getFeed],
  ['POST', '/feed/seen', markFeedSeen],
  ['GET', '/players/:ref/social', playerSocial],
]
