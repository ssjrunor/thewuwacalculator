/*
  Author: Runor Ewhro
  description: GET /builds/:id/cells/:scenarioId/benchmarks: a cell's 100% (bench) and 200% (perfect) builds, for the
               board's stat and DPR readout. the scorer scores each anchor state's pair once (POST /benchmarks), and
               R2 stores the response for every build at that state.
*/

import { scoredTeamDamage, type CellBenchmarksResponse } from '@lb/contract/api'
import type { ApiEnv } from '../../../env.ts'
import type { BenchmarkReply, BenchmarkRequest } from '../../scorer/benchmarks.ts'
import { repaired, storedCell } from './detail.ts'

// offlineAnchors.ts ER_TOLERANCE: a state counts as reached within this much below it
const ER_TOLERANCE = 1e-4

// timeout for the scorer: scoring takes a few hundred ms, and a cold isolate loading the ruleset up to a minute
const SCORE_TIMEOUT_MS = 60_000

// the response format version in its key
const REPLY_V = 1
const scoredKey = (request: BenchmarkRequest) =>
  `benchmark-scores/v${REPLY_V}/${request.rid}/${request.key}/s${request.seq}/${request.bench.toPrecision(17)}-${request.perfect.toPrecision(17)}.json`

// one scorer request per state at a time in an isolate, shared by concurrent hovers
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
      // 404: the ruleset has no benchmark cards for this state (none uploaded), and the response is not cached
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

// the build's scored state among those sharing its anchors: the highest it reaches (offlineAnchors anchorStateFor),
// else the lowest
function scoredAt(states: number[], energyRegen: number | null): number {
  const reached = energyRegen == null ? [] : states.filter((er) => er <= energyRegen + ER_TOLERANCE)
  return reached.length ? Math.max(...reached) : Math.min(...states)
}

// `energyRegen`: the build's own (its row's stats), for selecting its state among those sharing its anchors;
// `damage`: the cell's scored damage
export async function cellBenchmarks(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS' | 'SCORER'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null, sequence: number, energyRegen: number | null, damage: number | null)
  : Promise<CellBenchmarksResponse> {
  const cell = await storedCell(env, resonator, buildId, rulesetId, scenarioId, detailId)
  // the editor total only: the row's dpr is the submitted build's, so the members fallback does not apply
  const team = repaired(cell) ? scoredTeamDamage({ damage, dpr: null }, String(resonator), null, true) : cell.contribution?.team?.total ?? null
  const anchors = cell.anchors
  if (!anchors) return { scenarioId, team, energyRegen: null, bench: null, perfect: null }
  const reply = await benchmarksOf(env, { rid: rulesetId, key: scenarioId.slice(rulesetId.length + 1), seq: sequence,
    bench: anchors.benchDamage, perfect: anchors.perfectDamage })
  const er = reply?.energyRegen
  return { scenarioId, team, energyRegen: er?.states.length ? { at: scoredAt(er.states, energyRegen), low: er.low, high: er.high } : null,
    bench: reply?.bench ?? null, perfect: reply?.perfect ?? null }
}
