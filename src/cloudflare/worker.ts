/*
  Author: Runor Ewhro
  description: routes site requests to the app's server (every /api request), preview handlers, share and leaderboard
               pages, or static assets.
*/

import { reasonText } from '../domain/leaderboard/messages'
import { onLeaderboardPage } from './leaderboardPages'
import { onSharePage } from './sharePages'
import { onOgRequest, type OgContext } from './og/route'
import { APP_HOSTS } from '../app/property'

interface CldfEnv {
  ASSETS: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  }
  // the app's server worker (services/app), when bound
  SERVER?: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  }
  // the app's shares, read by the share pages (sharePages.ts); the server writes them
  SHARES?: { get(key: string): Promise<string | null> }
}

// every app API request goes to the server
const SERVER_PREFIX = '/api/'

const CANONICAL_HOST = APP_HOSTS.canonical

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

export default {
  async fetch(request: Request, env: CldfEnv, ctx: OgContext): Promise<Response> {
    const canonicalRedirect = getCanonicalRedirect(request)
    if (canonicalRedirect) {
      return canonicalRedirect
    }

    // forward the unread request body
    const path = new URL(request.url).pathname
    if (path.startsWith(SERVER_PREFIX)) {
      if (!env.SERVER) return Response.json({ error: { code: 'not_found', message: 'the server is not available here' } }, { status: 404 })
      try {
        return await env.SERVER.fetch(request)
      } catch (error) {
        // the server worker itself failed (a broken deploy, its cpu or memory limit)
        console.error('app server failed', error)
        return Response.json({ error: { code: 'unavailable', message: reasonText('unavailable') } },
          { status: 503, headers: { 'retry-after': '30', 'cache-control': 'private, no-store' } })
      }
    }

    // handle leaderboard, preview and modulation routes before static assets as configured in wrangler.jsonc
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

    return env.ASSETS.fetch(request)
  },
}
