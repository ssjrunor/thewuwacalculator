/*
  Author: Runor Ewhro
  description: uploads a ruleset's benchmark cards (scripts/anchorgen benchmarks.ts, sent by `lb benchmarks` and `lb
               publish`): one file per scenario, the 100% and 200% builds behind its anchors, which a board cell's
               benchmark readout scores (api/board/benchmarks.ts). they are display data stored beside the ruleset and
               outside its manifest, so a published ruleset accepts them; each is stored with its sha256, and a file
               whose hash is already stored is not sent again.
*/

import { HttpError, json, readJsonBody } from '../../lib/http.ts'
import { benchmarksKey, getRuleset } from '../../db/rulesets.ts'
import type { RouteContext } from '../router.ts'
import { authorize } from '../auth/staff.ts'
import type { ScenarioBenchmarksFile } from '@lb/contract/ruleset'

// '<resonator>/<team>-<weapon>.json', the stage's file names
const BENCHMARK_PATH = /^\d+\/[A-Za-z0-9_][A-Za-z0-9_.-]*\.json$/
// the largest file a scenario writes is near 100 KB
const BENCHMARK_BYTES = 4 * 2 ** 20
// files one request asks about: each is an R2 head, inside a request's subrequest budget
export const MISSING_BENCHMARKS_MAX = 500

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

async function knownRuleset(context: RouteContext): Promise<string> {
  await authorize(context, 'rulesets.manage')
  if (!await getRuleset(context.env.LB, context.params.id)) throw new HttpError('not_found', `ruleset ${context.params.id} is not published`)
  return context.params.id
}

// PUT /admin/rulesets/:id/benchmarks?path=: one scenario's benchmark file
export async function uploadBenchmarks(context: RouteContext): Promise<Response> {
  const id = await knownRuleset(context)
  const path = context.url.searchParams.get('path') ?? ''
  if (!BENCHMARK_PATH.test(path)) throw new HttpError('bad_request', 'path is <resonator>/<team>-<weapon>.json')
  const body = await context.request.arrayBuffer()
  if (body.byteLength > BENCHMARK_BYTES) throw new HttpError('bad_request', `a benchmark file is at most ${BENCHMARK_BYTES} bytes`)
  let file: ScenarioBenchmarksFile
  try { file = JSON.parse(new TextDecoder().decode(body)) } catch { throw new HttpError('bad_request', 'a benchmark file is json') }
  if (file?.schema !== 1 || typeof file.scenario !== 'string' || !path.startsWith(`${file.scenario.split(':')[0]}/`)
    || !Array.isArray(file.echoes) || !Array.isArray(file.cards) || !file.sequences || typeof file.sequences !== 'object') {
    throw new HttpError('bad_request', 'not a benchmark file for this path')
  }
  const sha256 = hex(await crypto.subtle.digest('SHA-256', body))
  await context.env.LB_DATA.put(benchmarksKey(id, path), body, { httpMetadata: { contentType: 'application/json' }, customMetadata: { sha256 } })
  return json({ path, sha256, bytes: body.byteLength }, { status: 201 })
}

// POST /admin/rulesets/:id/benchmarks/missing { files: { path: sha256 } }: the paths not stored with that hash
export async function missingBenchmarks(context: RouteContext): Promise<Response> {
  const id = await knownRuleset(context)
  const body = await readJsonBody<{ files?: unknown }>(context.request, 128 * (MISSING_BENCHMARKS_MAX + 1))
  const files = body.files && typeof body.files === 'object' ? Object.entries(body.files as Record<string, unknown>) : null
  if (!files || files.length > MISSING_BENCHMARKS_MAX
    || !files.every(([path, sha]) => BENCHMARK_PATH.test(path) && typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha))) {
    throw new HttpError('bad_request', `files maps at most ${MISSING_BENCHMARKS_MAX} benchmark paths to sha256 hex strings`)
  }
  const stored = await Promise.all(files.map(([path]) => context.env.LB_DATA.head(benchmarksKey(id, path))))
  return json({ missing: files.filter(([, sha], index) => stored[index]?.customMetadata?.sha256 !== sha).map(([path]) => path) })
}
