/*
  Author: Runor Ewhro
  description: the site worker: serves static assets, the google oauth endpoints for drive sync, leaderboard and
               shared rotation previews (leaderboardPages.ts, sharePages.ts) and their pictures (og/route.ts), and
               forwards /api/lb/* to the LEADERBOARD service binding.
*/

import {
  onExchangeCode,
  onRefreshToken,
  type GglAuthEnv,
} from '../infra/googleDrive/server/googleOAuthServer'
import {
  onShareRequest,
  type ShareEnv,
  type ShareServerResult,
} from '../infra/shares/server/shareServer'
import { onLeaderboardPage } from './leaderboardPages'
import { onSharePage } from './sharePages'
import { onOgRequest, type OgContext } from './og/route'

interface CldfEnv extends GglAuthEnv, ShareEnv {
  ASSETS: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  }
  // the leaderboard api worker (services/leaderboard), when bound
  LEADERBOARD?: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  }
}

const LEADERBOARD_PREFIX = '/api/lb/'

const CANONICAL_HOST = 'thewuwacalculator.com'

function makeJsonResponse({ body, status, headers }: ShareServerResult): Response {
  const contentType = headers?.['Content-Type'] ?? 'application/json'
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      ...headers,
      'Content-Type': contentType,
    },
  })
}

function getCanonicalRedirect(request: Request): Response | null {
  const url = new URL(request.url)
  const host = url.hostname.toLowerCase()
  const isCanonicalHost = host === CANONICAL_HOST

  if (!isCanonicalHost) return null

  let changed = false
  if (url.protocol === 'http:') {
    url.protocol = 'https:'
    changed = true
  }

  return changed ? Response.redirect(url.toString(), 301) : null
}

async function onApiRqst(request: Request, env: CldfEnv): Promise<Response | null> {
  const url = new URL(request.url)
  const body = await request.text()

  // handle only the oauth endpoints; other requests are served by the asset handler
  if (url.pathname === '/api/exchange-code') {
    return makeJsonResponse(await onExchangeCode({ body, env, method: request.method }))
  }

  if (url.pathname === '/api/refresh-token') {
    return makeJsonResponse(await onRefreshToken({ body, env, method: request.method }))
  }

  if (url.pathname === '/api/shares' || url.pathname.startsWith('/api/shares/')) {
    const clientId = request.headers.get('CF-Connecting-IP')
      ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
      ?? 'local'

    return makeJsonResponse(await onShareRequest({
      body,
      clientId,
      env,
      method: request.method,
      requestUrl: request.url,
    }))
  }

  return null
}

export default {
  async fetch(request: Request, env: CldfEnv, ctx: OgContext): Promise<Response> {
    const canonicalRedirect = getCanonicalRedirect(request)
    if (canonicalRedirect) {
      return canonicalRedirect
    }

    // forward before the body is read
    if (new URL(request.url).pathname.startsWith(LEADERBOARD_PREFIX)) {
      return env.LEADERBOARD
        ? env.LEADERBOARD.fetch(request)
        : Response.json({ error: { code: 'not_found', message: 'the leaderboard is not available here' } }, { status: 404 })
    }

    // the worker handles only /leaderboard/*, /og/* and /modulation first (wrangler.jsonc); every other page is a built
    // asset
    const ogPicture = await onOgRequest(request, env, ctx)
    if (ogPicture) {
      return ogPicture
    }

    const leaderboardPage = await onLeaderboardPage(request, env)
    if (leaderboardPage) {
      return leaderboardPage
    }

    const sharePage = await onSharePage(request, env)
    if (sharePage) {
      return sharePage
    }

    const apiResponse = await onApiRqst(request, env)
    if (apiResponse) {
      return apiResponse
    }

    return env.ASSETS.fetch(request)
  },
}
