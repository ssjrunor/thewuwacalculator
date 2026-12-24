/*
  Author: Runor Ewhro
  description: json responses, the ApiError envelope, cache headers and cors for the app origin. handlers throw
               HttpError, and the router returns it in the envelope.
*/

import type { ApiError } from '@app/contract/api'

export type ErrorCode = ApiError['error']['code']

const STATUS: Record<ErrorCode, number> = {
  bad_link: 400, not_kuro: 400, fetch_failed: 502, too_large: 413, bad_image: 422,
  not_fresh: 403, uid_unreadable: 422, unreadable: 422, incomplete_build: 422, read_failed: 503, blocked: 403, deleted: 403,
  duplicate: 409, rate_limited: 429, unauthorized: 401, forbidden: 403, not_found: 404,
  bad_request: 400, turnstile_failed: 403, internal: 500, suspended: 403, muted: 403, not_ready: 503,
  maintenance: 503, unavailable: 503,
}

export class HttpError extends Error {
  readonly code: ErrorCode
  readonly status: number
  // seconds until the request is worth sending again (Retry-After)
  readonly retryAfter: number | null

  constructor(code: ErrorCode, message: string, { status = STATUS[code], retryAfter = null }: { status?: number; retryAfter?: number | null } = {}) {
    super(message)
    this.name = 'HttpError'
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

interface ResponseOptions {
  status?: number
  // public edge cache seconds (s-maxage); omitted means private, no-store
  cacheSeconds?: number
  headers?: HeadersInit
}

export function json(body: unknown, options: ResponseOptions = {}): Response {
  // responses are private and uncached by default; public edge caching requires an explicit duration
  const headers = new Headers(options.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  headers.set('cache-control', options.cacheSeconds != null
    ? `public, max-age=0, s-maxage=${options.cacheSeconds}`
    : 'private, no-store')
  return new Response(JSON.stringify(body), { status: options.status ?? 200, headers })
}

export function errorResponse(error: HttpError): Response {
  const body: ApiError = { error: { code: error.code, message: error.message } }
  return json(body, { status: error.status, ...(error.retryAfter == null ? {} : { headers: { 'retry-after': String(error.retryAfter) } }) })
}

// cors for the app's origin, with credentials for the session cookie
export function withCors(response: Response, request: Request, appOrigin: string): Response {
  const origin = request.headers.get('origin')
  if (origin !== appOrigin) return response
  const next = new Response(response.body, response)
  next.headers.set('access-control-allow-origin', appOrigin)
  next.headers.set('access-control-allow-credentials', 'true')
  next.headers.append('vary', 'Origin')
  return next
}

export function preflight(request: Request, appOrigin: string): Response {
  const headers = new Headers({ 'access-control-max-age': '600' })
  if (request.headers.get('origin') === appOrigin) {
    headers.set('access-control-allow-origin', appOrigin)
    headers.set('access-control-allow-credentials', 'true')
    headers.set('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    headers.set('access-control-allow-headers', 'content-type, x-turnstile-token')
  }
  return new Response(null, { status: 204, headers })
}

// a request body as it arrives: the field names of `T` (a contract request type), each value unread, so a handler
// checks every field it uses
export type Unchecked<T> = { [K in keyof T]?: unknown }

// the request body as json; throws unless it is a json object. only the object shape is checked: name the contract
// type as `T` to keep its field names, and check each value before use
export async function readJsonBody<T extends object = Record<string, unknown>>(request: Request, maxBytes = 16_384): Promise<Unchecked<T>> {
  // the limit counts decoded string characters; accepted JSON is a non-null object, excluding arrays
  const text = await request.text()
  if (text.length > maxBytes) throw new HttpError('bad_request', "that's too long to save", { status: 413 })
  try {
    const value = JSON.parse(text)
    if (value == null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return value as Unchecked<T>
  } catch {
    throw new HttpError('bad_request', "couldn't read that request")
  }
}

// a whole number query parameter clamped to 1..max; a missing or unreadable value returns the fallback
export const clampedInt = (params: URLSearchParams, name: string, fallback: number, max: number): number =>
  Math.min(max, Math.max(1, Number(params.get(name)) || fallback))

export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? 'unknown'
}

export function redirect(location: string, cookie?: string): Response {
  const headers = new Headers({ location, 'cache-control': 'private, no-store' })
  if (cookie) headers.set('set-cookie', cookie)
  return new Response(null, { status: 302, headers })
}
