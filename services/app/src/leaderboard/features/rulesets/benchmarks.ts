/*
  Author: Runor Ewhro
  description: uploads a ruleset's benchmark cards (scripts/anchorgen benchmarks.ts, sent by `lb benchmarks` and `lb
               publish`): one file per scenario with the 100% and 200% builds behind its anchors, stored outside the
               manifest, so a published ruleset accepts them.
*/

import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { getRuleset } from '../../db/rulesets.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { authorize } from '../../../platform/auth/staff.ts'
import type { ScenarioBenchmarksFile } from '@lb/contract/ruleset'
import { benchmarksKey } from '../../shared/r2.ts'
import { sha256Hex } from '../../../platform/shared/hash.ts'

// '<resonator>/<team>-<weapon>.json', the file names the benchmark stage writes
const BENCHMARK_PATH = /^\d+\/[A-Za-z0-9_][A-Za-z0-9_.-]*\.json$/
// size limit of a benchmark file; a scenario's largest is near 100 KB
const BENCHMARK_BYTES = 4 * 2 ** 20
// files per request, each an R2 head within a request's subrequest limit
const MISSING_BENCHMARKS_MAX = 500

async function knownRuleset(context: RouteContext): Promise<string> {
  await authorize(context, 'lb.rulesets.manage')
  if (!await getRuleset(context.env.DB, context.params.id)) throw new HttpError('not_found', `ruleset ${context.params.id} is not published`)
  return context.params.id
}

// PUT /admin/rulesets/:id/benchmarks?path=: one scenario's benchmark file
async function uploadBenchmarks(context: RouteContext): Promise<Response> {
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
  const sha256 = await sha256Hex(body)
  await context.env.LB_DATA.put(benchmarksKey(id, path), body, { httpMetadata: { contentType: 'application/json' }, customMetadata: { sha256 } })
  return json({ path, sha256, bytes: body.byteLength }, { status: 201 })
}

// POST /admin/rulesets/:id/benchmarks/missing { files: { path: sha256 } }: the paths without a stored file of that
// hash
async function missingBenchmarks(context: RouteContext): Promise<Response> {
  const id = await knownRuleset(context)
  const body = await readJsonBody(context.request, 128 * (MISSING_BENCHMARKS_MAX + 1))
  const files = body.files && typeof body.files === 'object' ? Object.entries(body.files as Record<string, unknown>) : null
  if (!files || files.length > MISSING_BENCHMARKS_MAX
    || !files.every(([path, sha]) => BENCHMARK_PATH.test(path) && typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha))) {
    throw new HttpError('bad_request', `files maps at most ${MISSING_BENCHMARKS_MAX} benchmark paths to sha256 hex strings`)
  }
  const stored = await Promise.all(files.map(([path]) => context.env.LB_DATA.head(benchmarksKey(id, path))))
  return json({ missing: files.filter(([, sha], index) => stored[index]?.customMetadata?.sha256 !== sha).map(([path]) => path) })
}

export const routes: Route[] = [
  ['PUT', '/admin/rulesets/:id/benchmarks', uploadBenchmarks],
  ['POST', '/admin/rulesets/:id/benchmarks/missing', missingBenchmarks],
]
