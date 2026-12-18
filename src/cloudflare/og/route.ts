/*
  Author: Runor Ewhro
  description: draws the composed link previews on request from live data and stores them in the edge cache.
*/

// /og/player/<p|u|b>/<slug, uid or build id>.png?v=, /og/build/<build id>.png?v=, /og/board/<board slug>.png?d= (a
//   board and its #1), /og/share/<token>.png (a shared rotation)
// an address includes a version (a hash of the drawn data, or the day for a board), so a change has a new address; an
//   address with another version redirects to the current one. leaderboardPages.ts and sharePages.ts build their
//   addresses here

// relative imports, because the worker bundle does not resolve the app's @ alias for subpaths
import layoutWasm from 'satori/yoga.wasm'
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm'
import seoExtras from '../../shared/lib/seoExtras.generated.json'
import boardArt from '../../data/leaderboard/boardArt.generated.json'
import type { SeoBoard, SeoExtras } from '../../shared/lib/seoGraph'
import { ROVER_PAIRS } from '../../domain/entities/roverGender'
import { ATTR_COLORS } from '../../domain/gameData/attributeDisplay'
import type { BoardResponse, BuildDetailResponse, PlayerProfileResponse } from '../../domain/leaderboard/api'
import type { ImageFrame } from '../../domain/leaderboard/documents'
import { type ArtPoint, LIVE, isHex, ogArtPath, type OgNode } from './kit.ts'
import { boardCard, buildCard, profileCard, rotationCard, type Person, type Scene } from './cards.ts'
import { OG_FONT_FILES, type OgFont, dataUri, prepare, renderPng } from './render.ts'

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface OgEnv {
  ASSETS: Fetcher
  LEADERBOARD?: Fetcher
  SHARES?: { get(key: string): Promise<string | null> }
}

export interface OgContext {
  waitUntil(promise: Promise<unknown>): void
}

// version of the cards' look, part of every cached picture's key
const STYLE = '3'
const API_WAIT_MS = 2500
const YEAR_S = 60 * 60 * 24 * 365
const DAY_S = 60 * 60 * 24
const HOUR_S = 60 * 60

// the leaderboard api endpoints the page heads read
export async function lbApi<T>(env: { LEADERBOARD?: Fetcher }, origin: string, path: string): Promise<T | null> {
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

// a short stable hash of a picture's inputs
function versionOf(value: unknown): string {
  let hash = 0x811c9dc5
  for (const char of `${STYLE}:${JSON.stringify(value)}`) {
    hash ^= char.codePointAt(0)!
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

// resonators: a build has a form id (either rover), and boards, art and names use the board's id
const BOARDS = Object.values((seoExtras as SeoExtras).boards)
const MALE_OF = new Map<string, string>(ROVER_PAIRS.flatMap((pair) => [[pair.male, pair.male], [pair.female, pair.male]]))
const ROVER_IDS = new Set<string>(ROVER_PAIRS.flatMap((pair) => [pair.male, pair.female]))
export const boardOfResonator = (id: string): SeoBoard | null => BOARDS.find((b) => b.id === (MALE_OF.get(id) ?? id)) ?? null
export const boardOfSlug = (slug: string): SeoBoard | null => BOARDS.find((b) => b.slug === slug) ?? null
export const attributeColor = (board: SeoBoard | null) => (board && ATTR_COLORS[board.attribute as keyof typeof ATTR_COLORS]) || LIVE

const ART = boardArt as unknown as Record<string, ArtPoint>
const sceneKey = (id: string) => ROVER_IDS.has(id) ? 'rover' : (MALE_OF.get(id) ?? id)

// a player's shown name: the profile's display name, else the in-game one
export const playerName = (player: PlayerProfileResponse | null, fallback: string | null | undefined) =>
  player?.anonymous ? 'A player' : player?.profile?.displayName ?? player?.name ?? fallback ?? 'A player'

// the fields of a person's profile used in their card
function lookOf(player: PlayerProfileResponse | null, fallbackName: string | null | undefined) {
  const profile = player?.anonymous ? null : player?.profile ?? null
  return {
    name: playerName(player, fallbackName),
    accent: isHex(profile?.accent) ? profile.accent : LIVE,
    accent2: player?.angel && isHex(profile?.accent2) ? profile.accent2 : null,
    angel: Boolean(player?.angel),
    avatar: profile?.avatar ?? null,
    avatarFrame: profile?.avatarFrame ?? null,
    banner: profile?.banner ?? null,
    bannerFrame: profile?.bannerFrame ?? null,
    bio: profile?.bio?.trim() || null,
  }
}

// the picture addresses used in page heads

export type PlayerAddress = { uid: string } | { buildId: string } | { slug: string }

export const playerApi = (who: PlayerAddress) => 'uid' in who ? `/players/${encodeURIComponent(who.uid)}`
  : 'buildId' in who ? `/builds/${encodeURIComponent(who.buildId)}/player` : `/people/${encodeURIComponent(who.slug)}`

const playerKey = (who: PlayerAddress) => 'uid' in who ? `u/${encodeURIComponent(who.uid)}`
  : 'buildId' in who ? `b/${encodeURIComponent(who.buildId)}` : `p/${encodeURIComponent(who.slug)}`

const playerVersion = (player: PlayerProfileResponse) => versionOf(lookOf(player, null))

export const playerImageUrl = (origin: string, who: PlayerAddress, player: PlayerProfileResponse) =>
  `${origin}/og/player/${playerKey(who)}.png?v=${playerVersion(player)}`

function buildVersion(build: BuildDetailResponse, player: PlayerProfileResponse | null) {
  const best = build.best
  return versionOf({
    who: build.anonymous ? null : lookOf(player, build.name),
    seq: build.snapshot.resonator.sequence,
    form: build.snapshot.resonator.id,
    score: best?.score ?? null, rank: best?.rank ?? null, total: best?.total ?? null,
    scenario: best?.scenario ?? null, weapon: build.snapshot.weapon.id,
    sets: build.snapshot.echoes.map((echo) => echo.set),
  })
}

export const buildImageUrl = (origin: string, build: BuildDetailResponse, player: PlayerProfileResponse | null) =>
  `${origin}/og/build/${encodeURIComponent(build.buildId)}.png?v=${buildVersion(build, player)}`

const today = () => new Date().toISOString().slice(0, 10)

export const shareImageUrl = (origin: string, token: string) => `${origin}/og/share/${encodeURIComponent(token)}.png?v=${STYLE}`

// the source pictures of a card

// a built file, or null: the asset host responds to a missing file with the app's html page (single-page fallback)
async function builtFile(env: OgEnv, origin: string, path: string): Promise<ArrayBuffer | null> {
  const response = await env.ASSETS.fetch(new Request(`${origin}${path}`))
  return response.ok && !response.headers.get('content-type')?.includes('text/html') ? response.arrayBuffer() : null
}

type Fonts = OgFont[]
let fonts: Promise<Fonts> | null = null
function loadFonts(env: OgEnv, origin: string): Promise<Fonts> {
  fonts ??= Promise.all(OG_FONT_FILES.map(async ({ file, ...font }) => {
    const data = await builtFile(env, origin, `/assets/og/fonts/${file}`)
    if (!data) throw new Error(`og font ${file} is not in the build`)
    return { ...font, data }
  })).catch((error) => {
    fonts = null
    throw error
  })
  return fonts
}

// the png or jpeg copy of a game picture, by its path in the app's data
async function gameArt(env: OgEnv, origin: string, gamePath: string | null | undefined): Promise<string | null> {
  if (!gamePath) return null
  const path = ogArtPath(gamePath)
  const bytes = await builtFile(env, origin, path)
  return bytes ? dataUri(bytes, path.endsWith('.jpg') ? 'image/jpeg' : 'image/png') : null
}

const faceOf = (env: OgEnv, origin: string, id: string) => gameArt(env, origin, `/assets/game/resonators/profiles/${id}.webp`)

async function sceneOf(env: OgEnv, origin: string, resonatorId: string): Promise<Scene | null> {
  const key = sceneKey(resonatorId)
  const point = ART[key]
  const src = point ? await gameArt(env, origin, `/assets/game/resonators/art/${key}-scene.webp`) : null
  return src && point ? { src, point } : null
}

const attributeIcon = (env: OgEnv, origin: string, board: SeoBoard | null) =>
  board ? gameArt(env, origin, `/assets/game/attributes/icons/${board.attribute}.webp`) : Promise.resolve(null)

// an upload cropped around its frame's point by cloudflare's image transformations, as a still jpeg, because satori
// does not read the stored webp. without transformations (wrangler dev) the picture is left out
async function upload(origin: string, id: string | null, size: { width: number; height: number }, frame: ImageFrame | null, fallback: { x: number; y: number }) {
  if (!id) return null
  const point = frame ?? fallback
  try {
    const response = await fetch(`${origin}/api/lb/media/${encodeURIComponent(id.replace(/^media:/, ''))}`, {
      cf: { image: { ...size, fit: 'cover', gravity: { x: point.x / 100, y: point.y / 100 }, format: 'baseline-jpeg', anim: false, quality: 85 } },
    } as RequestInit)
    const type = response.headers.get('content-type') ?? ''
    return response.ok && /image\/(jpeg|png)/.test(type) ? dataUri(await response.arrayBuffer(), type.split(';')[0]) : null
  } catch {
    return null
  }
}

const BANNER_POINT = { x: 50, y: 35 }
const AVATAR_POINT = { x: 50, y: 50 }

async function personOf(origin: string, look: ReturnType<typeof lookOf>, avatarSize: number): Promise<Person> {
  return {
    name: look.name,
    accent: look.accent,
    accent2: look.accent2,
    angel: look.angel,
    avatar: await upload(origin, look.avatar, { width: avatarSize, height: avatarSize }, look.avatarFrame, AVATAR_POINT),
  }
}

interface Catalogs {
  weapons: Map<string, string>
  sets: Map<number, string>
}
let catalogs: Promise<Catalogs> | null = null
// weapon and set icons by id, with the beta data's additions to live
function loadCatalogs(env: OgEnv, origin: string): Promise<Catalogs> {
  const read = async <T>(path: string): Promise<T[]> => {
    const bytes = await builtFile(env, origin, path)
    return bytes ? JSON.parse(new TextDecoder().decode(bytes)) as T[] : []
  }
  catalogs ??= (async () => {
    const [weapons, betaWeapons, sets, betaSets] = await Promise.all([
      read<{ id: string; icon: string }>('/data/live/weapons/catalog.json'), read<{ id: string; icon: string }>('/data/beta/weapons/catalog.json'),
      read<{ id: number; icon: string }>('/data/live/sonata/sets.json'), read<{ id: number; icon: string }>('/data/beta/sonata/sets.json'),
    ])
    return {
      weapons: new Map([...betaWeapons, ...weapons].map((w) => [w.id, w.icon])),
      sets: new Map([...betaSets, ...sets].map((s) => [s.id, s.icon])),
    }
  })()
  return catalogs
}

// the cards, each built from the data its page reads

interface Drawn {
  // the current version for the address, the redirect target of any other
  version: string | null
  draw: () => Promise<OgNode>
  maxAge: number
}

async function playerDrawn(env: OgEnv, origin: string, who: PlayerAddress): Promise<Drawn | null> {
  const player = await lbApi<PlayerProfileResponse>(env, origin, playerApi(who))
  if (!player || player.anonymous) return null
  const look = lookOf(player, null)
  return {
    version: playerVersion(player),
    maxAge: YEAR_S,
    draw: async () => {
      const [person, banner] = await Promise.all([
        personOf(origin, look, 330),
        upload(origin, look.banner, { width: 1200, height: 630 }, look.bannerFrame, BANNER_POINT),
      ])
      return profileCard({ person, bio: look.bio, banner })
    },
  }
}

async function buildDrawn(env: OgEnv, origin: string, buildId: string): Promise<Drawn | null> {
  const id = encodeURIComponent(buildId)
  const [build, player] = await Promise.all([
    lbApi<BuildDetailResponse>(env, origin, `/builds/${id}`),
    lbApi<PlayerProfileResponse>(env, origin, `/builds/${id}/player`),
  ])
  if (!build) return null
  return {
    version: buildVersion(build, player),
    maxAge: YEAR_S,
    draw: async () => {
      const formId = build.snapshot.resonator.id
      const board = boardOfResonator(formId)
      const best = build.best
      const members = best?.scenario.members.filter((m) => m !== formId && m !== best.scenario.resonatorId) ?? []
      const pieces = new Map<number, number>()
      for (const echo of build.snapshot.echoes) pieces.set(echo.set, (pieces.get(echo.set) ?? 0) + 1)
      const { weapons, sets } = await loadCatalogs(env, origin)
      const [person, scene, icon, weapon, setIcons, team] = await Promise.all([
        build.anonymous ? null : personOf(origin, lookOf(player, build.name), 56),
        sceneOf(env, origin, formId),
        attributeIcon(env, origin, board),
        gameArt(env, origin, weapons.get(best?.scenario.weaponId ?? build.snapshot.weapon.id ?? '')),
        Promise.all([...pieces].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1])
          .map(async ([set, n]) => ({ icon: await gameArt(env, origin, sets.get(set)), pieces: n }))),
        Promise.all(members.map(async (m) => ({ face: await faceOf(env, origin, m), name: boardOfResonator(m)?.name ?? '' }))),
      ])
      return buildCard({
        person,
        resonator: board?.name ?? 'Resonator',
        attributeColor: attributeColor(board),
        attributeIcon: icon,
        scene,
        sequence: build.snapshot.resonator.sequence,
        score: best?.score ?? null,
        rank: best?.rank ?? null,
        total: best?.total ?? null,
        weapon,
        sets: setIcons.filter((s): s is { icon: string; pieces: number } => s.icon != null),
        team,
      })
    },
  }
}

async function boardDrawn(env: OgEnv, origin: string, slug: string): Promise<Drawn | null> {
  const board = boardOfSlug(slug)
  if (!board) return null
  return {
    version: `${today()}.${STYLE}`,
    maxAge: DAY_S,
    draw: async () => {
      const [standings, scene, icon] = await Promise.all([
        lbApi<BoardResponse>(env, origin, `/boards/${encodeURIComponent(board.id)}?limit=1`),
        sceneOf(env, origin, board.id),
        attributeIcon(env, origin, board),
      ])
      const row = standings?.rows[0]
      const topName = row ? (row.anonymous ? 'A player' : row.look?.displayName ?? row.name ?? 'A player') : ''
      return boardCard({
        name: board.name,
        attributeColor: attributeColor(board),
        attributeIcon: icon,
        scene,
        total: standings?.total ?? 0,
        top: row ? {
          name: topName,
          avatar: row.anonymous ? null : await upload(origin, row.look?.avatar ?? null, { width: 64, height: 64 }, row.look?.avatarFrame ?? null, AVATAR_POINT),
          score: row.score,
          sequence: row.sequence,
        } : null,
      })
    },
  }
}

// a shared rotation in the form used by sharePages.ts: its name, team and, when shared, each member's damage
export interface SharedRotation {
  name: string
  team: string[]
  total: number | null
  damage: Map<string, number>
}

export function readSharedRotation(raw: string | null): SharedRotation | null {
  if (!raw) return null
  try {
    const doc = JSON.parse(raw) as {
      kind?: string
      rotation?: { name?: string; scenario?: { team?: { members?: Array<{ resonatorId?: string }> } } }
      preview?: { total?: number; members?: Array<{ id?: string; avg?: number }> }
    }
    if (doc.kind !== 'rotation-export' || !doc.rotation) return null
    const preview = doc.preview?.members?.filter((m): m is { id: string; avg: number } => typeof m.id === 'string' && typeof m.avg === 'number') ?? []
    const team = preview.length ? preview.map((m) => m.id)
      : (doc.rotation.scenario?.team?.members ?? []).map((m) => m.resonatorId).filter((id): id is string => typeof id === 'string')
    return {
      name: doc.rotation.name?.trim() || 'Team rotation',
      team,
      total: preview.length && typeof doc.preview?.total === 'number' ? doc.preview.total : null,
      damage: new Map(preview.map((m) => [m.id, m.avg])),
    }
  } catch {
    return null
  }
}

export const SHARE_KEY = (token: string) => `share:v1:${token}`

async function shareDrawn(env: OgEnv, origin: string, token: string): Promise<Drawn | null> {
  const rotation = readSharedRotation(await env.SHARES?.get(SHARE_KEY(token)) ?? null)
  if (!rotation || !rotation.team.length) return null
  return {
    // a share is immutable, so its picture changes only with the cards' look
    version: STYLE,
    maxAge: DAY_S * 30,
    draw: async () => {
      // the lead is the member with the most damage, else the first
      const lead = [...rotation.team].sort((a, b) => (rotation.damage.get(b) ?? 0) - (rotation.damage.get(a) ?? 0))[0]
      const [scene, members] = await Promise.all([
        sceneOf(env, origin, lead),
        Promise.all(rotation.team.map(async (id) => {
          const board = boardOfResonator(id)
          return { name: board?.name ?? '', face: await faceOf(env, origin, id), color: attributeColor(board), avg: rotation.damage.get(id) ?? null }
        })),
      ])
      return rotationCard({ name: rotation.name, lead: scene, members, total: rotation.total })
    },
  }
}

function drawnFor(env: OgEnv, origin: string, parts: string[]): Promise<Drawn | null> | null {
  const [kind, a, b] = parts
  const id = (value: string | undefined) => value?.endsWith('.png') ? decodeURIComponent(value.slice(0, -4)) : null
  if (kind === 'player' && b) {
    const value = id(b)
    if (!value) return null
    const who: PlayerAddress | null = a === 'p' ? { slug: value } : a === 'u' ? { uid: value } : a === 'b' ? { buildId: value } : null
    return who ? playerDrawn(env, origin, who) : null
  }
  if (parts.length !== 2 || !id(a)) return null
  if (kind === 'build') return buildDrawn(env, origin, id(a)!)
  if (kind === 'board') return boardDrawn(env, origin, id(a)!)
  if (kind === 'share') return shareDrawn(env, origin, id(a)!)
  return null
}

type EdgeCache = { match(request: Request): Promise<Response | undefined>; put(request: Request, response: Response): Promise<void> }
const edgeCache = () => (globalThis as unknown as { caches?: { default?: EdgeCache } }).caches?.default ?? null

// the response for /og/*, or null for any other path
export async function onOgRequest(request: Request, env: OgEnv, ctx: OgContext): Promise<Response | null> {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/og/')) return null
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 })
  const cache = edgeCache()
  const hit = await cache?.match(request)
  if (hit) return hit

  let drawn: Drawn | null = null
  try {
    drawn = await drawnFor(env, url.origin, url.pathname.split('/').filter(Boolean).slice(1))
  } catch {
    drawn = null
  }
  if (!drawn) return new Response('Not found', { status: 404, headers: { 'cache-control': 'public, max-age=300' } })

  // redirect a stale version to the current picture. an address without one (a built board page's) is drawn directly
  // and cached for an hour, because a chat app may not follow a redirect for a picture
  const key = drawn.version == null ? null : url.pathname.startsWith('/og/board/') ? 'd' : 'v'
  const asked = key ? url.searchParams.get(key) : null
  const maxAge = key && asked == null ? HOUR_S : drawn.maxAge
  if (key && asked != null && asked !== drawn.version) {
    const current = new URL(url.pathname, url.origin)
    current.searchParams.set(key, drawn.version!)
    return new Response(null, { status: 302, headers: { location: current.toString(), 'cache-control': 'public, max-age=300' } })
  }

  await prepare(layoutWasm, resvgWasm)
  const png = await renderPng(await drawn.draw(), await loadFonts(env, url.origin))
  const response = new Response(png as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': 'image/png',
      'cache-control': `public, max-age=${maxAge}${maxAge === YEAR_S ? ', immutable' : ''}`,
      'x-robots-tag': 'noindex',
    },
  })
  if (cache && request.method === 'GET') ctx.waitUntil(cache.put(request, response.clone()))
  return response
}
