/*
  Author: Runor Ewhro
  description: gives a shared rotation link (/modulation?s=<token>) the rotation's name, team and composed picture
               (og/route.ts) in its preview; other /modulation addresses are served as built.
*/

import { type PageIdentity, withIdentity } from './head'
import { SHARE_KEY, attributeColor, boardOfResonator, readSharedRotation, shareImageUrl } from './og/route'

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
}

export interface SharePagesEnv {
  ASSETS: Fetcher
  SHARES?: { get(key: string): Promise<string | null> }
}

const TOKEN = /^[A-Za-z0-9_-]{16,96}$/

const listed = (names: string[]) => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

export async function onSharePage(request: Request, env: SharePagesEnv): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  const token = url.searchParams.get('s')
  if (url.pathname !== '/modulation' || !token || !TOKEN.test(token) || !env.SHARES) return null
  const [page, raw] = await Promise.all([env.ASSETS.fetch(request), env.SHARES.get(SHARE_KEY(token)).catch(() => null)])
  const rotation = readSharedRotation(raw)
  if (!rotation) return page
  const names = rotation.team.map((id) => boardOfResonator(id)?.name).filter((name): name is string => Boolean(name))
  const lead = [...rotation.team].sort((a, b) => (rotation.damage.get(b) ?? 0) - (rotation.damage.get(a) ?? 0))[0]
  const identity: PageIdentity = {
    title: rotation.name,
    description: names.length ? `A team rotation for ${listed(names)}.` : 'A team rotation.',
    url: `${url.origin}/modulation?s=${encodeURIComponent(token)}`,
    image: rotation.team.length ? { url: shareImageUrl(url.origin, token), alt: rotation.name, width: 1200, height: 630 } : null,
    color: lead ? attributeColor(boardOfResonator(lead)) : undefined,
  }
  return withIdentity(page, identity)
}
