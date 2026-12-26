/*
  Author: Runor Ewhro
  description: a method and path router for the app's api: `:name` segments become params, and handlers receive the request,
               the env, the execution context and one `now` per request.
*/

import type { ApiEnv } from '../../env.ts'
import { HttpError } from './envelope.ts'
import type { LoginProvider, ServicePart } from '@app/contract/api'
import type { OAuthProvider } from '../auth/oauth.ts'
import type { DiscordApi } from '../clients/discord.ts'

// the app's routes are at /api. /api/lb is the leaderboard's, where the app's routes also respond; Cloudflare Access
// guards its /admin
export const API_PREFIX = '/api'
export const LEGACY_PREFIX = '/api/lb'

// a handler's dependencies beyond the bindings, substituted by tests and local runs. a feature adds its own by
// augmenting this interface (the leaderboard's card reader, leaderboard/clients/reader.ts)
export interface ApiServices {
  // sign-in providers; the configured ones (platform/auth/oauth.ts) by default
  oauth?: Partial<Record<LoginProvider, OAuthProvider>>
  // discord's linked roles api (platform/clients/discord.ts) by default
  discord?: DiscordApi
  // the fetch for google's token endpoint when renewing a drive grant (platform/features/google/accountDrive.ts)
  google?: typeof fetch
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

type Handler = (context: RouteContext) => Promise<Response>

interface RouteOptions {
  // a GET that writes (a sign-in redirect), refused while the service is read-only; other methods always write
  writes?: boolean
}

// a feature's route: method, path and handler, mounted in order by the worker
export type Route = readonly [method: string, path: string, handler: Handler, options?: RouteOptions]

interface Registered {
  method: string
  segments: string[]
  handler: Handler
  writes: boolean
  part: ServicePart | null
}

interface MountOptions {
  // the part of the app the routes belong to, whose notices refuse them (platform/http/gate.ts); the app's own when
  // unset
  part?: ServicePart
}

export class Router {
  private readonly routes: Registered[] = []

  on(method: string, path: string, handler: Handler, { writes = method !== 'GET' }: RouteOptions = {}, part: ServicePart | null = null): this {
    this.routes.push({ method, segments: path.split('/').filter(Boolean), handler, writes, part })
    return this
  }

  mount(routes: readonly Route[], { part }: MountOptions = {}): this {
    for (const [method, path, handler, options] of routes) this.on(method, path, handler, options, part ?? null)
    return this
  }

  match(method: string, path: string): { handler: Handler; params: Record<string, string>; writes: boolean; part: ServicePart | null } {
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
      if (route.method === method) return { handler: route.handler, params, writes: route.writes, part: route.part }
    }
    throw pathMatched ? new HttpError('bad_request', `${method} is not allowed here`, { status: 405 }) : new HttpError('not_found', 'no such route')
  }
}
