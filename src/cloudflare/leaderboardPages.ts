/*
  Author: Runor Ewhro
  description: serves leaderboard addresses at the edge: links to a build or player get its title, description, colour
               and composed picture (og/route.ts), and every other page is served as built
               (tools/seo/writeStaticRoutes.mjs).
*/

// relative imports, because the worker bundle does not resolve the app's @ alias for subpaths
import type { BuildDetailResponse, PlayerProfileResponse } from '../domain/leaderboard/api'
import { slugOfSegment } from '../domain/leaderboard/people'
import { type PageIdentity, withIdentity } from './head'
import {
  type PlayerAddress, attributeColor, boardOfResonator, boardOfSlug, buildImageUrl, lbApi, playerApi, playerImageUrl, playerName,
} from './og/route'

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface LeaderboardPagesEnv {
  ASSETS: Fetcher
  LEADERBOARD?: Fetcher
}

const LB = '/leaderboard'
const PICTURE = { width: 1200, height: 630 }

// sim values are truncated for display, as in the app
const truncTo = (value: number, digits: number) => Math.trunc(value * 10 ** digits) / 10 ** digits
const whole = (value: number) => truncTo(value, 0).toLocaleString('en-US')
const plural = (n: number, word: string) => `${whole(n)} ${word}${n === 1 ? '' : 's'}`

// a build's share address (/leaderboard/build/<id>), used by every copied build link; the app redirects it
const buildPath = (origin: string, buildId: string) => `${origin}${LB}/build/${encodeURIComponent(buildId)}`

async function buildPage(env: LeaderboardPagesEnv, url: URL, buildId: string): Promise<PageIdentity | null> {
  const id = encodeURIComponent(buildId)
  const [build, player] = await Promise.all([
    lbApi<BuildDetailResponse>(env, url.origin, `/builds/${id}`),
    lbApi<PlayerProfileResponse>(env, url.origin, `/builds/${id}/player`),
  ])
  if (!build) return null
  const board = boardOfResonator(build.snapshot.resonator.id)
  const resonator = board?.name ?? 'Resonator'
  const who = build.anonymous || !build.name ? 'A player' : playerName(player, build.name)
  const best = build.best
  const facts = [
    best?.rank != null && best.total != null ? `#${whole(best.rank)} of ${whole(best.total)}` : null,
    best?.score != null ? `${truncTo(best.score, 1).toFixed(1)}% build score` : null,
  ].filter(Boolean)
  return {
    title: `${who}'s ${resonator}`,
    description: facts.length ? `${facts.join(', ')}.` : `S${build.snapshot.resonator.sequence} ${resonator}.`,
    // a build's canonical address, shared by every page it can open on
    url: buildPath(url.origin, buildId),
    image: { url: buildImageUrl(url.origin, build, player), alt: `${who}'s ${resonator}`, ...PICTURE },
    color: (build.anonymous ? null : player?.profile?.accent) ?? attributeColor(board),
  }
}

const decoded = (part: string) => { try { return decodeURIComponent(part) } catch { return part } }

async function playerPage(env: LeaderboardPagesEnv, url: URL, address: PlayerAddress): Promise<PageIdentity | null> {
  const player = await lbApi<PlayerProfileResponse>(env, url.origin, playerApi(address))
  if (!player) return null
  const who = playerName(player, null)
  const profile = player.anonymous ? null : player.profile
  return {
    title: who,
    // the description is the profile's signature, or the build count without one
    description: profile?.bio?.trim() || `${plural(player.builds.length, 'build')} on the leaderboards.`,
    url: `${url.origin}${url.pathname}`,
    image: player.anonymous ? null : { url: playerImageUrl(url.origin, address, player), alt: who, ...PICTURE },
    color: profile?.accent ?? attributeColor(null),
    type: 'profile',
  }
}

async function shell(env: LeaderboardPagesEnv, request: Request, path: string): Promise<Response> {
  const url = new URL(request.url)
  return env.ASSETS.fetch(new Request(`${url.origin}${path}`, { headers: request.headers }))
}

// the head of a leaderboard page, or null when the asset host serves the page unchanged
export async function onLeaderboardPage(request: Request, env: LeaderboardPagesEnv): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  // the uploads page (/leaderboard) is prebuilt; an address with an open build shares that build
  if (url.pathname === LB || url.pathname === `${LB}/`) {
    const opened = url.searchParams.get('build')
    return opened ? withIdentity(await env.ASSETS.fetch(request), await buildPage(env, url, opened)) : null
  }
  if (!url.pathname.startsWith(`${LB}/`)) return null
  const parts = url.pathname.split('/').filter(Boolean)

  // a share address always describes its own build, whichever build is open on it
  const buildId = parts[1] === 'build' && parts[2] ? decoded(parts[2]) : url.searchParams.get('build')
  const address: PlayerAddress | null = parts[1] === 'p' ? parts[2] ? { slug: slugOfSegment(decoded(parts[2])) } : null
    : parts[1] !== 'player' ? null
    : parts[2] === 'build' ? parts[3] ? { buildId: parts[3] } : null
    : parts[2] ? { uid: parts[2] } : null
  // a board and the two indexes have built pages; every other leaderboard address (a player, me, activity) opens the
  // leaderboard's shell
  const built = parts.length === 2 && (boardOfSlug(parts[1]) != null || ['boards', 'profiles'].includes(parts[1]))
  if (!buildId && !address) {
    return built || parts.length < 2 ? null : shell(env, request, LB)
  }
  const page = built ? env.ASSETS.fetch(request) : shell(env, request, LB)
  // an open build sets the preview on any page (a board, a profile, me); when it cannot be read, a player's page uses
  // the player
  const identity = (buildId ? await buildPage(env, url, buildId) : null)
    ?? (address ? await playerPage(env, url, address) : null)
  return withIdentity(await page, identity)
}
