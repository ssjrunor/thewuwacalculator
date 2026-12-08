/*
  Author: Runor Ewhro
  description: the leaderboard's addresses at the edge. a link to one build or one player gets that build's or
               player's own title, description and picture before any javascript runs, so it unfurls as itself in
               discord, reddit, x and search. every other leaderboard page is served as built
               (tools/seo/writeStaticRoutes.mjs).
*/

// relative imports: the worker bundle does not resolve the app's @ alias for subpaths
import seoExtras from '../shared/lib/seoExtras.generated.json'
import type { SeoExtras, SeoBoard } from '../shared/lib/seoGraph'
import { ROVER_PAIRS } from '../domain/entities/roverGender'
import type { BuildDetailResponse, PlayerProfileResponse } from '../domain/leaderboard/api'

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface LeaderboardPagesEnv {
  ASSETS: Fetcher
  LEADERBOARD?: Fetcher
}

const LB = '/leaderboard'
const SITE = 'thewuwacalculator'
// a slow api never holds the page: past this the page goes out as built
const API_WAIT_MS = 1500

const BOARDS = Object.values((seoExtras as SeoExtras).boards)
const MALE_OF = new Map<string, string>(ROVER_PAIRS.flatMap((pair) => [[pair.male, pair.male], [pair.female, pair.male]]))

// a build's resonator, either rover form included, to its board
function boardOf(resonatorId: string): SeoBoard | null {
  const id = MALE_OF.get(resonatorId) ?? resonatorId
  return BOARDS.find((board) => board.id === id) ?? null
}

const isBoardSlug = (segment: string) => BOARDS.some((board) => board.slug === segment)

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// sim values are truncated for display, never rounded (as the app shows them)
const truncTo = (value: number, digits: number) => Math.trunc(value * 10 ** digits) / 10 ** digits
const formatTrunc = (value: number) => truncTo(value, 0).toLocaleString('en-US')
const formatTruncCompact = (value: number, digits: number) => truncTo(value, digits).toFixed(digits)

const plural = (n: number, word: string) => `${formatTrunc(n)} ${word}${n === 1 ? '' : 's'}`

interface PageIdentity {
  title: string
  description: string
  url: string
  image?: string
}

// replaces the head's identity; the page's own structured data and readable body stay as built
function rewriteHead(html: string, page: PageIdentity): string {
  const title = escapeAttr(page.title)
  const description = escapeAttr(page.description)
  const set = (pattern: RegExp, value: string) => { html = html.replace(pattern, value) }
  set(/<title>.*?<\/title>/s, `<title>${title}</title>`)
  set(/(<meta\s+(?:name|property)="(?:description|og:description|twitter:description)"\s+content=")[^"]*"/gi, `$1${description}"`)
  set(/(<meta\s+(?:name|property)="(?:og:title|twitter:title)"\s+content=")[^"]*"/gi, `$1${title}"`)
  set(/(<meta\s+property="og:url"\s+content=")[^"]*"/i, `$1${escapeAttr(page.url)}"`)
  set(/(<link\s+rel="canonical"\s+href=")[^"]*"/i, `$1${escapeAttr(page.url)}"`)
  // one build or one player is shared, not searched: the board and the profile index carry the searchable page
  set(/(<meta\s+name="robots"\s+content=")[^"]*"/i, '$1noindex,follow"')
  if (page.image) set(/(<meta\s+(?:name|property)="(?:og:image|twitter:image)"\s+content=")[^"]*"/gi, `$1${escapeAttr(page.image)}"`)
  return html
}

async function api<T>(env: LeaderboardPagesEnv, origin: string, path: string): Promise<T | null> {
  if (!env.LEADERBOARD) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_WAIT_MS)
  try {
    const response = await env.LEADERBOARD.fetch(new Request(`${origin}/api/lb${path}`, { signal: controller.signal }))
    return response.ok ? await response.json() as T : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function buildPage(env: LeaderboardPagesEnv, url: URL, buildId: string): Promise<PageIdentity | null> {
  const build = await api<BuildDetailResponse>(env, url.origin, `/builds/${encodeURIComponent(buildId)}`)
  if (!build) return null
  const board = boardOf(build.snapshot.resonator.id)
  const resonator = board?.name ?? 'Resonator'
  const who = build.anonymous || !build.name ? 'A player' : build.name
  const best = build.best
  const place = best?.rank != null && best.total != null ? `#${formatTrunc(best.rank)} of ${formatTrunc(best.total)}` : null
  const facts = [
    best?.score != null ? `build score ${formatTruncCompact(best.score, 1)}%` : null,
    best?.dpr != null ? `${formatTrunc(best.dpr)} DPR` : null,
    build.stats ? `${formatTruncCompact(build.stats.critValue, 1)} Crit Value` : null,
  ].filter(Boolean)
  return {
    title: `${who}'s ${resonator}${place ? `, ${place}` : ''} | ${SITE}`,
    description: `${who}'s ${resonator} build on the Wuthering Waves leaderboard${facts.length ? `: ${facts.join(', ')}` : ''}. See its Echoes, weapon, team and stats.`,
    url: `${url.origin}${url.pathname}?build=${encodeURIComponent(buildId)}`,
    image: board?.image ? `${url.origin}${board.image}` : undefined,
  }
}

async function playerPage(env: LeaderboardPagesEnv, url: URL, uid: string): Promise<PageIdentity | null> {
  const player = await api<PlayerProfileResponse>(env, url.origin, `/players/${encodeURIComponent(uid)}`)
  if (!player) return null
  const who = player.name ?? 'A player'
  const ranked = player.builds.filter((b) => b.rank != null).sort((a, b) => (a.rank! / a.total) - (b.rank! / b.total))
  const top = ranked[0]
  const topBoard = top ? boardOf(top.resonatorId) : null
  const lead = top && topBoard ? `, best: ${topBoard.name} #${formatTrunc(top.rank!)} of ${formatTrunc(top.total)}` : ''
  return {
    title: `${who} | Wuthering Waves builds | ${SITE}`,
    description: `${who} on the Wuthering Waves leaderboards: ${plural(player.builds.length, 'build')}${lead}.`,
    url: `${url.origin}${url.pathname}`,
    image: topBoard?.image ? `${url.origin}${topBoard.image}` : undefined,
  }
}

async function shell(env: LeaderboardPagesEnv, request: Request, path: string): Promise<Response> {
  const url = new URL(request.url)
  return env.ASSETS.fetch(new Request(`${url.origin}${path}`, { headers: request.headers }))
}

async function withIdentity(page: Response, identity: PageIdentity | null): Promise<Response> {
  if (!identity || !page.ok || !page.headers.get('content-type')?.includes('text/html')) return page
  const html = rewriteHead(await page.text(), identity)
  const headers = new Headers(page.headers)
  headers.delete('content-length')
  headers.delete('etag')
  headers.set('cache-control', 'public, max-age=0, must-revalidate')
  return new Response(html, { status: page.status, headers })
}

// a leaderboard page, or null for the asset host to serve it unchanged
export async function onLeaderboardPage(request: Request, env: LeaderboardPagesEnv): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  if (!url.pathname.startsWith(`${LB}/`)) return null
  const parts = url.pathname.split('/').filter(Boolean)

  const buildId = url.searchParams.get('build')
  if (parts[1] === 'player') {
    const isBuild = parts[2] === 'build' && parts[3]
    const identity = isBuild ? await buildPage(env, url, parts[3]) : parts[2] ? await playerPage(env, url, parts[2]) : null
    return withIdentity(await shell(env, request, LB), identity)
  }
  if (buildId && parts.length === 2) {
    const [page, identity] = await Promise.all([env.ASSETS.fetch(request), buildPage(env, url, buildId)])
    return withIdentity(page, identity)
  }
  // every other leaderboard address the build has no page for opens the leaderboard's own shell, not the home page's
  if (parts.length >= 2 && !isBoardSlug(parts[1]) && !['boards', 'profiles'].includes(parts[1])) {
    return shell(env, request, LB)
  }
  return null
}
