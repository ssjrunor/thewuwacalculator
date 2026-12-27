/*
  Author: Runor Ewhro
  description: GET /builds/:id/cells/:scenarioId/benchmarks: a cell's 100% (bench) and 200% (perfect) builds, for the
               board's stat and DPR readout. the scorer scores each anchor state's pair once (POST /benchmarks), and
               R2 stores the response for every build at that state. GET .../compare is the build page's comparison:
               that pair with the echoes from the benchmark file, and the 0% build, which the scorer scores once per
               state under its own key.
*/

import { scoredTeamDamage, type CellBenchmark, type CellBenchmarksResponse, type CellCompareResponse, type CompareCard } from '@lb/contract/api'
import type { ApiEnv } from '../../../env.ts'
import type { BaselineReply, BenchmarkReply, BenchmarkRequest } from '../../scorer/benchmarks.ts'
import { benchmarkFile, benchmarkState, cardEchoes } from '../../shared/benchmarkCards.ts'
import { repaired, storedCell } from './detail.ts'

// offlineAnchors.ts ER_TOLERANCE: a state counts as reached within this much below it
const ER_TOLERANCE = 1e-4

// timeout for the scorer: scoring takes a few hundred ms, and a cold isolate loading the ruleset up to a minute
const SCORE_TIMEOUT_MS = 60_000

// the response format version in its key
const REPLY_V = 1
const BASELINE_V = 1
const stateKey = (request: BenchmarkRequest) =>
  `${request.rid}/${request.key}/s${request.seq}/${request.bench.toPrecision(17)}-${request.perfect.toPrecision(17)}.json`
const scoredKey = (request: BenchmarkRequest) =>
  request.baseline ? `benchmark-baseline/v${BASELINE_V}/${stateKey(request)}` : `benchmark-scores/v${REPLY_V}/${stateKey(request)}`

// a scorer without the 0% build answers a baseline request with the benchmark pair; that answer is kept this long
// before the scorer is asked again
const NO_BASELINE_KEEP_MS = 6 * 60 * 60_000

// one scorer request per state at a time in an isolate, shared by concurrent hovers
const pending = new Map<string, Promise<unknown>>()

async function scorerReply<T>(env: Pick<ApiEnv, 'LB_DATA' | 'SCORER'>, request: BenchmarkRequest, keep: (reply: T) => boolean = () => true)
  : Promise<T | null> {
  const key = scoredKey(request)
  if (!env.SCORER) return null
  let run = pending.get(key) as Promise<T | null> | undefined
  if (!run) {
    run = (async () => {
      const response = await env.SCORER!.fetch('https://scorer/benchmarks', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request), signal: AbortSignal.timeout(SCORE_TIMEOUT_MS) })
      // 404: the ruleset has no benchmark cards for this state (none uploaded), and the response is not cached
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`benchmarks: ${response.status} ${await response.text()}`)
      const reply = await response.json() as T
      if (keep(reply)) await env.LB_DATA.put(key, JSON.stringify(reply), { httpMetadata: { contentType: 'application/json' } })
      return reply
    })().finally(() => pending.delete(key))
    pending.set(key, run)
  }
  return run
}

async function benchmarksOf(env: Pick<ApiEnv, 'LB_DATA' | 'SCORER'>, request: BenchmarkRequest): Promise<BenchmarkReply | null> {
  const kept = await env.LB_DATA.get(scoredKey(request))
  return kept ? kept.json<BenchmarkReply>() : scorerReply<BenchmarkReply>(env, request)
}

// the state's 0% build, or null when it does not score or the scorer does not score 0% builds
async function baselineOf(env: Pick<ApiEnv, 'LB_DATA' | 'SCORER'>, request: BenchmarkRequest): Promise<CellBenchmark | null> {
  const ask = { ...request, baseline: true }
  const kept = await env.LB_DATA.get(scoredKey(ask))
  if (kept) {
    const body = await kept.json<Partial<BaselineReply>>()
    if ('baseline' in body || Date.now() - kept.uploaded.getTime() < NO_BASELINE_KEEP_MS) return body.baseline ?? null
  }
  // a reply without `baseline` is stored as it is, and the check above asks again after NO_BASELINE_KEEP_MS
  const reply = await scorerReply<Partial<BaselineReply>>(env, ask)
  return reply?.baseline ?? null
}

// the build's scored state among those sharing its anchors: the highest it reaches (offlineAnchors anchorStateFor),
// else the lowest
function scoredAt(states: number[], energyRegen: number | null): number {
  const reached = energyRegen == null ? [] : states.filter((er) => er <= energyRegen + ER_TOLERANCE)
  return reached.length ? Math.max(...reached) : Math.min(...states)
}

// the cell, its team damage, and its benchmark request; null request without anchors
async function cellOf(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS'>, resonator: number, buildId: string, rulesetId: string, scenarioId: string,
  detailId: string | null, sequence: number, damage: number | null) {
  const cell = await storedCell(env, resonator, buildId, rulesetId, scenarioId, detailId)
  // the editor total only: the row's dpr is the submitted build's, so the members fallback does not apply
  const team = repaired(cell) ? scoredTeamDamage({ damage, dpr: null }, String(resonator), null, true) : cell.contribution?.team?.total ?? null
  const anchors = cell.anchors
  const request: BenchmarkRequest | null = anchors ? { rid: rulesetId, key: scenarioId.slice(rulesetId.length + 1), seq: sequence,
    bench: anchors.benchDamage, perfect: anchors.perfectDamage } : null
  return { team, request }
}

const energyRegenOf = (reply: BenchmarkReply | null, energyRegen: number | null) => {
  const er = reply?.energyRegen
  return er?.states.length ? { at: scoredAt(er.states, energyRegen), low: er.low, high: er.high } : null
}

// `energyRegen`: the build's own (its row's stats), for selecting its state among those sharing its anchors;
// `damage`: the cell's scored damage
export async function cellBenchmarks(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS' | 'SCORER'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null, sequence: number, energyRegen: number | null, damage: number | null)
  : Promise<CellBenchmarksResponse> {
  const { team, request } = await cellOf(env, resonator, buildId, rulesetId, scenarioId, detailId, sequence, damage)
  const reply = request ? await benchmarksOf(env, request) : null
  return { scenarioId, team, energyRegen: energyRegenOf(reply, energyRegen), bench: reply?.bench ?? null, perfect: reply?.perfect ?? null }
}

// the comparison: as cellBenchmarks, with the cards' echoes from the benchmark file and the 0% build
export async function cellCompare(env: Pick<ApiEnv, 'LB_DATA' | 'BOARDS' | 'SCORER'>, resonator: number, buildId: string, rulesetId: string,
  scenarioId: string, detailId: string | null, sequence: number, energyRegen: number | null, damage: number | null)
  : Promise<CellCompareResponse> {
  const { team, request } = await cellOf(env, resonator, buildId, rulesetId, scenarioId, detailId, sequence, damage)
  if (!request) return { scenarioId, team, energyRegen: null, baseline: null, bench: null, perfect: null }
  const [reply, baseline, file] = await Promise.all([benchmarksOf(env, request), baselineOf(env, request),
    benchmarkFile(env.LB_DATA, request.rid, request.key)])
  const state = file ? benchmarkState(file, request.seq, request.bench, request.perfect)?.state : null
  const card = (scores: CellBenchmark | null, at: number | null | undefined): CompareCard | null => file && at != null
    ? { echoes: cardEchoes(file, at), stats: scores?.stats ?? null, dpr: scores?.dpr ?? null, team: scores?.team ?? null } : null
  return { scenarioId, team, energyRegen: energyRegenOf(reply, energyRegen), baseline,
    bench: card(reply?.bench ?? null, state?.[3]), perfect: card(reply?.perfect ?? null, state?.[4]) }
}
