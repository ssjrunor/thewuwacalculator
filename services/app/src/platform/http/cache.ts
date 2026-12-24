/*
  Author: Runor Ewhro
  description: edge-caches public reads (the workers cache api), keyed by the request url and a version of the
               response's inputs, so a change makes a new key.
*/

// a version is reused for VERSION_CACHE_S seconds (cachedVersion), so a change reaches cached reads within that time
// clock reads (clockJson) return the last window's copy and refresh in the background
// when storage is down, a read is answered with its last copy of any version, up to SPARE_S old
// a read with `fresh` in its query (the app's reads after its own write) skips the cache

import { json } from './envelope.ts'

// the cache key: the url with its query sorted, so equal reads share a key, plus the version
function keyFor(url: URL, version: string): Request {
  const params = [...url.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const key = new URL(url.origin + url.pathname)
  for (const [name, value] of params) key.searchParams.append(name, value)
  key.searchParams.set('__v', version)
  return new Request(key.toString())
}

// tags a cached response for the app's timing logs (Server-Timing cache;desc): hit, stale or miss
function tagged(response: Response, desc: 'hit' | 'miss'): Response {
  const out = new Response(response.body, response)
  out.headers.append('server-timing', `cache;desc=${desc}`)
  return out
}

const edgeCache = (): Cache | null => (typeof caches !== 'undefined' && 'default' in caches ? (caches as unknown as { default: Cache }).default : null)

export interface CachedRead {
  url: URL
  ctx: ExecutionContext
  // a string version of the response's inputs that changes with them
  version: () => Promise<string | number>
}

// maximum age of the last window's copy for a clock read
const LAST_CLOCK_S = 120
// delay before a background refresh starts, which sends the response first
const REFRESH_AFTER_MS = 50
// clock windows being made in this isolate; concurrent readers of a missing one share a single refresh
const making = new Set<string>()

// whether the read follows the app's own write (`fresh`), which skips the cache
const fresh = (url: URL) => url.searchParams.has('fresh')

// the longest a last copy is served while storage is down, which bounds how long a newly hidden profile can show in one
const SPARE_S = 3600

// a read's last copy has one key for every version the app asks for (`v`)
function spareKey(url: URL): Request {
  const plain = new URL(url)
  plain.searchParams.delete('v')
  plain.searchParams.delete('fresh')
  return keyFor(plain, 'spare')
}

// a public read's last copy, for a request that storage failed (entries/apiWorker.ts), or null. only public responses
// are stored, so any viewer can get one
export async function spareCopy(url: URL): Promise<Response | null> {
  const spare = await edgeCache()?.match(spareKey(url))
  if (!spare) return null
  const headers = new Headers(spare.headers)
  headers.set('cache-control', 'private, no-store')
  headers.append('server-timing', 'cache;desc=spare')
  return new Response(spare.body, { status: spare.status, headers })
}

const putSpare = (url: URL, cache: Cache, body: unknown) => cache.put(spareKey(url), json(body, { cacheSeconds: SPARE_S }))

// a public read versioned by the clock (every `ms`): this window's copy, else the last window's (up to LAST_CLOCK_S
// old) while this one is made in the background, else a new response. the last copy has its own key with a longer
// edge lifetime, and browsers cache neither (max-age 0)
export async function clockJson(read: Pick<CachedRead, 'url' | 'ctx'>, ms: number, seconds: number, produce: () => Promise<unknown>): Promise<Response> {
  const cache = edgeCache()
  if (fresh(read.url)) return json(await produce())
  if (!cache) return json(await produce(), { cacheSeconds: seconds })
  const key = keyFor(read.url, `t${Math.floor(Date.now() / ms)}`)
  const lastKey = keyFor(read.url, 'last')
  const hit = await cache.match(key)
  if (hit) return tagged(hit, 'hit')
  const make = async () => {
    const body = await produce()
    const response = json(body, { cacheSeconds: seconds })
    await Promise.all([cache.put(key, response.clone()), cache.put(lastKey, json(body, { cacheSeconds: LAST_CLOCK_S })), putSpare(read.url, cache, body)])
    return response
  }
  const last = await cache.match(lastKey)
  if (!last) return tagged(await make(), 'miss')
  // read the whole body before the refresh starts, because boards on this thread (local dev) block a streamed body
  const body = await last.text()
  if (!making.has(key.url)) {
    making.add(key.url)
    read.ctx.waitUntil(new Promise((resolve) => setTimeout(resolve, REFRESH_AFTER_MS)).then(make)
      .then(() => undefined, (error: unknown) => console.error('clock read refresh failed', error))
      .finally(() => making.delete(key.url)))
  }
  // browsers and proxies cache the response until its window ends
  const headers = new Headers(last.headers)
  headers.set('cache-control', `public, max-age=0, s-maxage=${seconds}`)
  headers.append('server-timing', 'cache;desc=stale')
  return new Response(body, { status: last.status, headers })
}

// a version string that changes with the response's inputs
const VERSION_ORIGIN = 'https://lb-version.invalid/'
// maximum versions stored in this isolate; the oldest are removed first
const VERSIONS_HELD = 4_096
const versions = new Map<string, { value: string; until: number }>()

// a public read's version, read from its source (a board object, D1) at most once per `seconds` in this isolate and
// in this colo's edge cache. a copy stores its read time, so a change shows within `seconds`; 0 reads the source
// every time
export async function cachedVersion(ctx: ExecutionContext, key: string, seconds: number,
  ask: () => Promise<string | number>): Promise<string> {
  if (!(seconds > 0)) return String(await ask())
  const now = Date.now()
  const held = versions.get(key)
  if (held && held.until > now) return held.value
  const cache = edgeCache()
  const request = new Request(`${VERSION_ORIGIN}${encodeURIComponent(key)}`)
  const hit = cache ? await cache.match(request) : undefined
  // the edge copy's format: '<read at>|<version>'
  const text = hit ? await hit.text() : null
  const bar = text?.indexOf('|') ?? -1
  const askedAt = text && bar > 0 ? Number(text.slice(0, bar)) : NaN
  let value: string
  let until: number
  if (text && Number.isFinite(askedAt) && askedAt + seconds * 1000 > now) {
    value = text.slice(bar + 1)
    until = askedAt + seconds * 1000
  } else {
    value = String(await ask())
    until = now + seconds * 1000
    if (cache) {
      ctx.waitUntil(cache.put(request, new Response(`${now}|${value}`, { headers: { 'cache-control': `public, max-age=${seconds}` } }))
        .catch((error: unknown) => console.error('version cache put failed', error)))
    }
  }
  versions.delete(key)
  versions.set(key, { value, until })
  if (versions.size > VERSIONS_HELD) versions.delete(versions.keys().next().value!)
  return value
}

// the seconds a public read's version is reused (VERSION_CACHE_S); 0 when unset or invalid
export const versionSeconds = (env: { VERSION_CACHE_S?: string }): number => {
  const value = Number(env.VERSION_CACHE_S)
  return Number.isFinite(value) && value > 0 ? Math.min(value, 60) : 0
}

// a public read: the edge cache's response for this version, or a new one, which is stored
export async function publicJson(read: CachedRead, seconds: number, produce: () => Promise<unknown>): Promise<Response> {
  const cache = edgeCache()
  if (fresh(read.url)) return json(await produce())
  if (!cache) return json(await produce(), { cacheSeconds: seconds })
  const key = keyFor(read.url, String(await read.version()))
  const hit = await cache.match(key)
  if (hit) return tagged(hit, 'hit')
  const body = await produce()
  const response = json(body, { cacheSeconds: seconds })
  read.ctx.waitUntil(Promise.all([cache.put(key, response.clone()), putSpare(read.url, cache, body)]))
  return tagged(response, 'miss')
}

// owner-specific responses are uncached; other viewers get a public read
export const ownedOrPublicJson = (read: CachedRead, own: boolean, seconds: number, produce: () => Promise<unknown>): Promise<Response> =>
  own ? produce().then((body) => json(body)) : publicJson(read, seconds, produce)
