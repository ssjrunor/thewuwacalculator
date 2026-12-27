/*
  Author: Runor Ewhro
  description: POST /benchmarks: scores a cell's 100% (bench) and 200% (perfect) builds for the board's stat and DPR
               readout, from the ruleset's benchmark file. the cell's anchors identify the anchor state, so the scored
               builds are the ones its anchors were measured on. with `baseline`, it scores the build comparison's 0%
               build instead: the scenario with no echoes.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { CellBenchmark } from '@lb/contract/api'
import { scenarioParts, type ScenarioBenchmarksFile } from '@lb/contract/ruleset'
import { getRuleset } from '../db/rulesets.ts'
import type { ScorerEnv } from '../../env.ts'
import { scoreBuilds } from './score.ts'
import type { ScenarioScore } from '@lb/scoring'
import type { ScorerServices } from './session.ts'
import { benchmarkFile, benchmarkState, cardEchoes, sameAnchor } from '../shared/benchmarkCards.ts'

export interface BenchmarkRequest {
  rid: string
  // the scenario within its ruleset: <resonator>:<team>:<weapon>
  key: string
  seq: number
  // the cell's anchors, which identify its state
  bench: number
  perfect: number
  // score only the 0% build (BaselineReply)
  baseline?: boolean
}

export interface BenchmarkReply {
  mode: ScenarioBenchmarksFile['mode']
  // null outside `need`; else the lowest and highest states' energy regen, and every state with the cell's anchors,
  // because neighbouring states can share both builds
  energyRegen: { states: number[]; low: number; high: number } | null
  bench: CellBenchmark | null
  perfect: CellBenchmark | null
}

// the 0% build scored, or null when it does not score
export interface BaselineReply {
  baseline: CellBenchmark | null
}

const isBenchmarkRequest = (value: unknown): value is BenchmarkRequest => {
  const body = value as BenchmarkRequest
  return !!body && typeof body.rid === 'string' && typeof body.key === 'string' && /^\d+:[^:]+:\d+$/.test(body.key)
    && Number.isInteger(body.seq) && body.seq >= 0 && body.seq <= 6 && Number.isFinite(body.bench) && Number.isFinite(body.perfect)
    && (body.baseline === undefined || typeof body.baseline === 'boolean')
}

const scoreOf = (score: ScenarioScore | undefined): CellBenchmark | null => {
  const dpr = score?.dpr ?? score?.contribution?.damage
  return score?.status === 'ok' && score.stats && dpr != null ? { stats: score.stats, dpr, team: score.contribution?.team?.total ?? null } : null
}

// the scores of the cell's benchmark builds (or its 0% build), or null when the ruleset has no benchmark cards for its
// state
async function scoreBenchmarks(env: ScorerEnv, request: BenchmarkRequest, services: ScorerServices = {})
  : Promise<BenchmarkReply | BaselineReply | null> {
  const { resonatorId: resonator, weaponId: weapon } = scenarioParts(request.key)
  const file = await benchmarkFile(env.LB_DATA, request.rid, request.key)
  const found = file && benchmarkState(file, request.seq, request.bench, request.perfect)
  if (!file || !found) return null
  const { states, state } = found
  const ruleset = await getRuleset(env.DB, request.rid)
  if (!ruleset) throw new Error(`ruleset ${request.rid} is not published`)
  // the card in the form the anchor generator's verify stage scores: the scenario's weapon, levels maxed by scoring
  const snapshotOf = (echoes: BuildSnapshot['echoes']): BuildSnapshot => ({ v: 1, gameVer: ruleset.game_ver, uid: '', name: null,
    resonator: { id: resonator, level: 90, sequence: request.seq, skillLevels: {} }, weapon: { id: weapon, level: 90 }, echoes }) as BuildSnapshot
  const options = { detail: 'full', lane: 'bulk', checks: true } as const
  if (request.baseline) {
    const { scores } = await scoreBuilds(env, request, [snapshotOf([])], options, services)
    return { baseline: scoreOf(scores[0]) }
  }
  const builds = [state[3], state[4]]
  const present = builds.filter((build): build is number => build != null)
  const { scores } = await scoreBuilds(env, request, present.map((build) => snapshotOf(cardEchoes(file, build))), options, services)
  const scored = new Map(present.map((build, index) => [build, scores[index]!]))
  const benchmark = (build: number | null) => build == null ? null : scoreOf(scored.get(build))
  const ers = states.map(([er]) => er).filter((er): er is number => er != null)
  return {
    mode: file.mode,
    energyRegen: file.mode === 'need' && state[0] != null && ers.length ? { low: Math.min(...ers), high: Math.max(...ers),
      states: states.filter(([er, bench, perfect]) => er != null && sameAnchor(bench, request.bench) && sameAnchor(perfect, request.perfect)).map(([er]) => er!) } : null,
    bench: benchmark(builds[0]!), perfect: benchmark(builds[1]!),
  }
}

// the request handler: 404 when the ruleset has no benchmark cards for the cell's state
export async function benchmarksRequest(request: Request, env: ScorerEnv, services: ScorerServices = {}): Promise<Response> {
  const body = await request.json().catch(() => null)
  if (!isBenchmarkRequest(body)) return Response.json({ error: 'a benchmark request' }, { status: 400 })
  try {
    const reply = await scoreBenchmarks(env, body, services)
    return reply ? Response.json(reply) : Response.json({ error: 'no benchmark cards' }, { status: 404 })
  } catch (error) {
    console.error('benchmarks failed', `${body.rid}:${body.key} s${body.seq}`, error)
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 })
  }
}
