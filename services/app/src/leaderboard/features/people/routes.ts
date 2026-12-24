/*
  Author: Runor Ewhro
  description: profile routes by uid, address and build. a hidden uid is not readable by its digits, and an anonymous
               profile only by its owner; public profiles are edge-cached under their version.
*/

import { slugOfSegment } from '@app/contract/people'
import { HttpError, json } from '../../../platform/http/envelope.ts'
import { clockJson, ownedOrPublicJson, publicJson } from '../../../platform/http/cache.ts'
import { personOf, personOfSlug } from '../../../platform/features/account/people.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { getListedPlayer, getPlayer, isMasked } from '../../../platform/db/identity.ts'
import { BOARD_CACHE_S, liveGate, read } from '../boards/versions.ts'
import { PROFILES_CACHE_S, PROFILES_WINDOW_MS, parseProfilesQuery, profiles } from './profiles.ts'
import { replica } from '../../../platform/db/replica.ts'
import { viewerOwns, visibleBuild } from '../builds/lifecycle.ts'
import { playerProfile, profileVersion } from './profile.ts'
import { requireLiveRuleset } from '../boards/boards.ts'

async function getProfiles(context: RouteContext): Promise<Response> {
  const filter = parseProfilesQuery(context.url.searchParams)
  return clockJson(context, PROFILES_WINDOW_MS, PROFILES_CACHE_S, () => profiles(context.env, filter))
}

const notAvailable = () => new HttpError('not_found', "couldn't find that player")

const personKey = (person: { accountId: string | null; uids: string[] }) => `profile:${person.accountId ?? ''}:${person.uids.join(',')}`

// a public profile by uid; hidden uids return not found, and anonymous profiles only load for their owner
async function getPlayerProfile(context: RouteContext): Promise<Response> {
  const { env, params } = context
  if (!/^\d{9}$/.test(params.uid)) throw new HttpError('bad_request', 'a UID has 9 digits')
  await liveGate(context)
  const player = await getListedPlayer(replica(env), params.uid)
  if (!player) throw notAvailable()
  if (player.hide_uid || isMasked(player)) {
    // the uid's owner reads their own profile without the hidden and anonymous checks, uncached
    if (!await viewerOwns(context, params.uid)) throw notAvailable()
    const own = await getListedPlayer(env.DB, params.uid)
    if (!own) throw notAvailable()
    return json(await playerProfile(env, await requireLiveRuleset(env.DB), own, true, await personOf(env.DB, own.uid, { own: true })))
  }
  const person = await personOf(replica(env), player.uid)
  // read the response from the primary, which also rechecks that the profile is public
  return publicJson(read(context, personKey(person), () => profileVersion(env.DB, person)), BOARD_CACHE_S, async () => {
    const fresh = await getListedPlayer(env.DB, params.uid)
    if (!fresh || fresh.hide_uid || isMasked(fresh)) throw notAvailable()
    return playerProfile(env, await requireLiveRuleset(env.DB), fresh, true, await personOf(env.DB, fresh.uid))
  })
}

// a public profile by its account's address (/leaderboard/p/<slug>): the account's publicly visible uids, headed by
// one that shows its digits. an earlier slug returns the same profile with the current slug
async function getPersonProfile(context: RouteContext): Promise<Response> {
  const { env, now } = context
  const slug = slugOfSegment(context.params.slug)
  await liveGate(context)
  const person = await personOfSlug(replica(env), slug, now)
  if (!person) throw notAvailable()
  // the response is read from the primary, which also checks that the slug is this person's
  return publicJson(read(context, personKey(person), () => profileVersion(env.DB, person)), BOARD_CACHE_S, async () => {
    const fresh = await personOfSlug(env.DB, slug, Date.now())
    const face = fresh ? await getPlayer(env.DB, fresh.face) : null
    if (!fresh || !face) throw notAvailable()
    return playerProfile(env, await requireLiveRuleset(env.DB), face, face.hide_uid !== 1, fresh)
  })
}

// the profile of a build's owner, including one with a hidden uid, and excluding an anonymous one
async function getBuildPlayer(context: RouteContext): Promise<Response> {
  const { env } = context
  await liveGate(context)
  const { own, uid } = await visibleBuild(context)
  const player = await getPlayer(replica(env), uid)
  if (!player || (isMasked(player) && !own)) throw notAvailable()
  const person = await personOf(replica(env), uid, { own })
  // the response is read from the primary, which also checks that the viewer can see it
  return ownedOrPublicJson(read(context, personKey(person), () => profileVersion(env.DB, person)), own, BOARD_CACHE_S, async () => {
    const fresh = await getPlayer(env.DB, uid)
    if (!fresh || (isMasked(fresh) && !own)) throw notAvailable()
    return playerProfile(env, await requireLiveRuleset(env.DB), fresh, fresh.hide_uid !== 1, await personOf(env.DB, uid, { own }))
  })
}

export const routes: Route[] = [
  ['GET', '/builds/:id/player', getBuildPlayer],
  ['GET', '/players/:uid', getPlayerProfile],
  ['GET', '/people/:slug', getPersonProfile],
  ['GET', '/profiles', getProfiles],
]
