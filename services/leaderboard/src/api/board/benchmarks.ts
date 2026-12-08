/*
  Author: Runor Ewhro
  description: GET /builds/:id/cells/:scenarioId/benchmarks: a cell's 100% (bench) and 200% (perfect) builds beside
               the build, for the board's stat and dpr readout. the benchmark builds depend only on the scenario,
               sequence and anchor state, so the scorer (POST /benchmarks) scores a state's pair once, on its first
               ask, and the answer is kept in R2 for the ruleset's life; every build scored at that state reads it.
*/

import type { CellBenchmarksResponse } from '@lb/contract/api'
import type { ApiEnv } from '../../env.ts'
import type { BenchmarkReply, BenchmarkRequest } from '../../scorer/benchmarks.ts'
import { cellDetail } from './queries.ts'

// offlineAnchors.ts ER_TOLERANCE: a state counts as reached this far below it
const ER_TOLERANCE = 1e-4

// the scorer's answer is a few hundred ms of scoring; a minute covers a cold isolate loading the ruleset
const SCORE_TIMEOUT_MS = 60_000

// the reply's format, in its key: a reply of another shape is never read back
const REPLY_V = 1
const scoredKey = (request: BenchmarkRequest) =>
  `benchmark-scores/v${REPLY_V}/${request.rid}/${request.key}/s${request.seq}/${request.bench.toPrecision(17)}-${request.perfect.toPrecision(17)}.json`

// one scorer request per state at a time within an isolate: hovers that arrive together wait on the first
const pending = new Map<string, Promise<BenchmarkReply | null>>()

async function benchmarksOf(env: Pick<ApiEnv, 'LB_DATA' | 'SCORER'>, request: BenchmarkRequest): Promise<BenchmarkReply | null> {
  const key = scoredKey(request)
  const kept = await env.LB_DATA.get(key)
  if (kept) return kept.json<BenchmarkReply>()
  if (!env.SCORER) return null
  let run = pending.get(key)
  if (!run) {
    run = (async () => {
      const response = await env.SCORER!.fetch('https://scorer/benchmarks', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request), signal: AbortSignal.timeout(SCORE_TIMEOUT_MS) })
      // 404: the ruleset has no benchmark cards for this state (none uploaded yet), and the answer is not cached
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`benchmarks: ${response.status} ${await response.text()}`)
      const reply = await response.json() as BenchmarkReply
      await env.LB_DATA.put(key, JSON.stringify(reply), { httpMetadata: { contentType: 'application/json' } })
      return reply
    })().finally(() => pending.delete(key))
    pending.set(key, run)
  }
  return run
}

// the state the build scored at, among those sharing its anchors: the highest it reaches (offlineAnchors
// anchorStateFor), else the lowest
function scoredAt(states: number[], energyRegen: number | null): number {
  const reached = energyRegen == null ? [] : states.filter((er) => er <= energyRegen + ER_TOLERANCE)
  return reached.length ? Math.max(...reached) : Math.min(...states)
}

// `energyRegen`: the build's own (its row's stats), which picks its state among those sharing its anchors
export async function cellBenchmarks(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS' | 'SCORER'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null, sequence: number, energyRegen: number | null): Promise<CellBenchmarksResponse> {
  const cell = await cellDetail(env, resonator, buildId, rulesetId, scenarioId, detailId)
  const team = cell.contribution?.team?.total ?? null
  const anchors = cell.anchors
  if (!anchors) return { scenarioId, team, energyRegen: null, bench: null, perfect: null }
  const reply = await benchmarksOf(env, { rid: rulesetId, key: scenarioId.slice(rulesetId.length + 1), seq: sequence,
    bench: anchors.benchDamage, perfect: anchors.perfectDamage })
  const er = reply?.energyRegen
  return { scenarioId, team, energyRegen: er?.states.length ? { at: scoredAt(er.states, energyRegen), low: er.low, high: er.high } : null,
    bench: reply?.bench ?? null, perfect: reply?.perfect ?? null }
}
