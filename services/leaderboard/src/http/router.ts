/*
  Author: Runor Ewhro
  description: a method and path router for /api/lb: `:name` segments become params, and handlers receive the request,
               the env, the execution context and one `now` per request.
*/

import type { ApiEnv } from '../env.ts'
import { HttpError } from './envelope.ts'
import type { LoginProvider } from '@lb/contract/api'
import type { CardReader } from '../clients/reader.ts'
import type { OAuthProvider } from '../auth/oauth.ts'
import type { DiscordApi } from '../clients/discord.ts'

export const API_PREFIX = '/api/lb'

// a handler's dependencies beyond the bindings, substituted by tests and local runs
export interface ApiServices {
  // reads a card image; browser rendering on READER_URL by default
  reader?: CardReader
  // sign-in providers; the configured ones (auth/oauth.ts) by default
  oauth?: Partial<Record<LoginProvider, OAuthProvider>>
  // discord's linked roles api (clients/discord.ts) by default
  discord?: DiscordApi
}

export interface RouteContext {
  request: Request
  env: ApiEnv
  ctx: ExecutionContext
  url: URL
  params: Record<string, string>
  now: number
  services: ApiServices
}

export type Handler = (context: RouteContext) => Promise<Response>

// a feature's route: method, path and handler, mounted in order by the worker
export type Route = readonly [method: string, path: string, handler: Handler]

interface Registered {
  method: string
  segments: string[]
  handler: Handler
}

export class Router {
  private readonly routes: Registered[] = []

  on(method: string, path: string, handler: Handler): this {
    this.routes.push({ method, segments: path.split('/').filter(Boolean), handler })
    return this
  }

  mount(routes: readonly Route[]): this {
    for (const [method, path, handler] of routes) this.on(method, path, handler)
    return this
  }

  match(method: string, path: string): { handler: Handler; params: Record<string, string> } {
    const parts = path.split('/').filter(Boolean)
    // record a matching path independent of its method, so an unsupported method returns 405 and an unknown path 404
    let pathMatched = false
    for (const route of this.routes) {
      if (route.segments.length !== parts.length) continue
      const params: Record<string, string> = {}
      const ok = route.segments.every((segment, index) => {
        if (segment.startsWith(':')) {
          params[segment.slice(1)] = decodeURIComponent(parts[index])
          return true
        }
        return segment === parts[index]
      })
      if (!ok) continue
      pathMatched = true
      if (route.method === method) return { handler: route.handler, params }
    }
    throw pathMatched ? new HttpError('bad_request', `${method} is not allowed here`, 405) : new HttpError('not_found', 'no such route')
  }
}
