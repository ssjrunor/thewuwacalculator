/*
  Author: Runor Ewhro
  description: the scorer's fetch handler, reachable only through the api's SCORER binding. POST /fill { a group
               message } returns the group's cell results with full breakdowns (BoardDO.fill), and POST /benchmarks
               (benchmarks.ts) scores a cell's benchmark builds.
*/

import type { ScorerEnv } from '../../env.ts'
import { isGroupMessage } from '../shared/messages.ts'
import { benchmarksRequest } from './benchmarks.ts'
import { scoreGroup } from './jobs.ts'
import type { ScorerServices } from './session.ts'

async function fillRequest(request: Request, env: ScorerEnv, services: ScorerServices): Promise<Response> {
  const body = await request.json().catch(() => null)
  if (!isGroupMessage(body)) return Response.json({ error: 'a group message' }, { status: 400 })
  try {
    const results = await scoreGroup(env, body, services, 'full')
    return Response.json(results.map((result) => ({ ...result, timing: undefined })))
  } catch (error) {
    console.error('fill failed', `${body.builds.length} builds of ${body.res}@${body.rid}:${body.key}`, error)
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 })
  }
}

export function scorerFetch(request: Request, env: ScorerEnv, services: ScorerServices = {}): Promise<Response> {
  const path = request.method === 'POST' ? new URL(request.url).pathname : null
  if (path === '/fill') return fillRequest(request, env, services)
  if (path === '/benchmarks') return benchmarksRequest(request, env, services)
  return Promise.resolve(new Response('not found', { status: 404 }))
}
