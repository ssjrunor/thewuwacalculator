/*
  Author: Runor Ewhro
  description: the fetch client for the app's server: the platform's routes, and each feature's routes under its own
               prefix (the leaderboard's /lb). it shares pending reads, sends read versions and `fresh` after a write,
               and reports how each request went to the app's status (status.ts).
*/

import type { ApiError } from '@/domain/app/api'
import { reasonText } from '@/domain/leaderboard/messages'
import { noteResponse, serverTiming } from '@/shared/lib/requestTiming'

// the app's server: its own routes at the root, and each feature's under its prefix (the leaderboard's /api/lb)
export const SERVER = '/api'
export const PLATFORM = SERVER

export class ServerError extends Error {
  readonly status: number
  readonly code: ApiError['error']['code']
  constructor(status: number, code: ApiError['error']['code'], message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

// a refusal's message: the server's own, or the line for its code
export function failureOf(status: number, body: ApiError | null): ServerError {
  const error = body?.error
  const message = typeof error?.message === 'string' && error.message.trim() ? error.message : reasonText(error?.code ?? 'internal')
  return new ServerError(status, error?.code ?? 'internal', message)
}

// plain reads in flight, by address: a second request for a pending read (StrictMode's second effect run in dev, two
// views of one board) shares its response
const inflight = new Map<string, Promise<unknown>>()

// the version of a read's inputs, from the feature with its prefix (the leaderboard's pulse, core/api/queries.ts). a
// read sends it as `v`, which skips edge copies older than the change
const versions = new Map<string, (path: string) => string | undefined>()
export const setReadVersions = (prefix: string, of: (path: string) => string | undefined) => { versions.set(prefix, of) }
const versionOf = (base: string, path: string) => versions.get(base)?.(path)

// called with each request's outcome: 'ok', 'unavailable' (its storage failed, or a last copy was served because it
// did) or 'maintenance' (refused by the server's mode). set in status.ts
export type ServiceOutcome = 'ok' | 'unavailable' | 'maintenance'
let watchService: (outcome: ServiceOutcome) => void = () => undefined
export const setServiceWatch = (watch: (outcome: ServiceOutcome) => void) => { watchService = watch }

// how long after the page's own write (or a settled submission) its reads send `fresh`, which the server responds to
// uncached, so the refetches show the write
const FRESH_MS = 10_000
let freshUntil = 0
export const markFresh = () => { freshUntil = Date.now() + FRESH_MS }

// a read's address: its path with the version of its inputs, and `fresh` after a write
function addressOf(base: string, path: string): string {
  const v = versionOf(base, path)
  const extra = [v ? `v=${encodeURIComponent(v)}` : null, Date.now() < freshUntil ? 'fresh=1' : null].filter(Boolean)
  return extra.length ? `${path}${path.includes('?') ? '&' : '?'}${extra.join('&')}` : path
}

export type CallInit = RequestInit & { json?: unknown }

// a request to `path` under `base` (PLATFORM, or a feature's prefix)
export function call<T>(base: string, path: string, init?: CallInit): Promise<T> {
  // a write always runs; a read (a GET with only hints such as priority) shares a pending one
  if (init && ((init.method ?? 'GET') !== 'GET' || init.json !== undefined || init.body != null)) {
    return send<T>(base, path, path, init).then((body) => { markFresh(); return body })
  }
  const address = addressOf(base, path)
  const key = `${base}${address}`
  const pending = inflight.get(key)
  if (pending) return pending as Promise<T>
  const started = send<T>(base, path, address, init).finally(() => inflight.delete(key))
  inflight.set(key, started)
  return started
}

async function send<T>(base: string, path: string, address: string, init?: CallInit): Promise<T> {
  const { json, ...rest } = init ?? {}
  const sent = performance.now()
  const response = await fetch(`${base}${address}`, {
    credentials: 'include',
    ...rest,
    headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  if (response.status === 204) return undefined as T
  const headed = performance.now()
  const text = await response.text().catch(() => '')
  let body: T | ApiError | null = null
  try { body = text ? JSON.parse(text) as T | ApiError : null } catch { body = null }
  // the timing logs (shared/lib/requestTiming.ts) match this name to the query that requested it
  const timing = { path, status: response.status, headersMs: headed - sent, bodyMs: performance.now() - headed,
    ...serverTiming(response.headers.get('server-timing')), chars: text.length }
  if (!response.ok) {
    const failure = failureOf(response.status, body as ApiError | null)
    noteResponse(failure, timing)
    if (failure.code === 'maintenance' || failure.code === 'unavailable') watchService(failure.code)
    throw failure
  }
  noteResponse(body, timing)
  // the status read has its own storage, so its outcome is not reported as the service's
  if (!(base === PLATFORM && path === '/status')) watchService(timing.cache === 'spare' ? 'unavailable' : 'ok')
  return body as T
}

// a query string from the defined, non-empty params
export const query = (params: Record<string, string | number | undefined>) => {
  const entries = Object.entries(params).filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== '')
  return entries.length ? `?${new URLSearchParams(entries.map(([key, value]) => [key, String(value)]))}` : ''
}
