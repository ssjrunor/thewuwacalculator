/*
  Author: Runor Ewhro
  description: POST /benchmarks: scores a cell's 100% (bench) and 200% (perfect) builds for the board's stat and dpr
               readout. the cards come from the ruleset's benchmark file (scripts/anchorgen benchmarks.ts, beside the
               ruleset in LB_DATA): the anchor state whose bench and perfect damage are the cell's anchors names them,
               so the builds scored are the ones the anchors were measured on. reachable only through the api's SCORER
               binding (api/board/benchmarks.ts), which stores each answer.
*/

import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { CellBenchmark } from '@lb/contract/api'
import type { ScenarioBenchmarksFile } from '@lb/contract/ruleset'
import { benchmarksKey, getRuleset } from '../db/rulesets.ts'
import type { ScorerEnv } from '../env.ts'
import { groupScores, type ScorerServices } from './job.ts'

export interface BenchmarkRequest {
  rid: string
  // the scenario within its ruleset: <resonator>:<team>:<weapon>
  key: string
  seq: number
  // the cell's anchors, which name its state
  bench: number
  perfect: number
}

export interface BenchmarkReply {
  mode: ScenarioBenchmarksFile['mode']
  // outside need, null. else the lowest and highest states' energy regen, and every state whose anchors are the
  // cell's: neighbouring states often share both builds, and the build's own energy regen picks among them
  energyRegen: { states: number[]; low: number; high: number } | null
  bench: CellBenchmark | null
  perfect: CellBenchmark | null
}

export const isBenchmarkRequest = (value: unknown): value is BenchmarkRequest => {
  const body = value as BenchmarkRequest
  return !!body && typeof body.rid === 'string' && typeof body.key === 'string' && /^\d+:[^:]+:\d+$/.test(body.key)
    && Number.isInteger(body.seq) && body.seq >= 0 && body.seq <= 6 && Number.isFinite(body.bench) && Number.isFinite(body.perfect)
}

// anchors are written once from the generator's numbers and stored as read, so a state matches to rounding at most
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

// the cell's benchmark builds scored, or null when the ruleset has no benchmark cards for its state
export async function scoreBenchmarks(env: ScorerEnv, request: BenchmarkRequest, services: ScorerServices = {}): Promise<BenchmarkReply | null> {
  const [resonator, team, weapon] = request.key.split(':') as [string, string, string]
  const object = await env.LB_DATA.get(benchmarksKey(request.rid, `${resonator}/${team}-${weapon}.json`))
  if (!object) return null
  const file = await object.json<ScenarioBenchmarksFile>()
  const states = file.sequences[String(request.seq)]
  const state = states?.find(([, bench, perfect]) => same(bench, request.bench) && same(perfect, request.perfect))
  if (!states || !state) return null
  const ruleset = await getRuleset(env.LB, request.rid)
  if (!ruleset) throw new Error(`ruleset ${request.rid} is not published`)
  // the card as the anchor generator's verify stage scores it: the scenario's weapon, levels maxed by scoring
  const snapshotOf = (card: number): BuildSnapshot => ({ v: 1, gameVer: ruleset.game_ver, uid: '', name: null,
    resonator: { id: resonator, level: 90, sequence: request.seq, skillLevels: {} }, weapon: { id: weapon, level: 90 },
    echoes: file.cards[card]!.map((at, slot) => {
      const [id, set, mainEcho, primaryKey, primaryValue, secondaryKey, secondaryValue, substats] = file.echoes[at]!
      return { slot, id, set, mainEcho: mainEcho === 1, main: { primary: { key: primaryKey, value: primaryValue },
        secondary: { key: secondaryKey, value: secondaryValue } }, substats: { ...substats } }
    }) } as BuildSnapshot)
  const cards = [state[3], state[4]]
  const present = cards.filter((card): card is number => card != null)
  const { scores } = await groupScores(env, request, present.map(snapshotOf), services, 'full')
  const scored = new Map(present.map((card, index) => [card, scores[index]!]))
  const benchmark = (card: number | null): CellBenchmark | null => {
    const score = card == null ? null : scored.get(card)
    const dpr = score?.dpr ?? score?.contribution?.damage
    return score?.status === 'ok' && score.stats && dpr != null
      ? { stats: score.stats, dpr, team: score.contribution?.team?.total ?? null } : null
  }
  const ers = states.map(([er]) => er).filter((er): er is number => er != null)
  return {
    mode: file.mode,
    energyRegen: file.mode === 'need' && state[0] != null && ers.length ? { low: Math.min(...ers), high: Math.max(...ers),
      states: states.filter(([er, bench, perfect]) => er != null && same(bench, request.bench) && same(perfect, request.perfect)).map(([er]) => er!) } : null,
    bench: benchmark(cards[0]!), perfect: benchmark(cards[1]!),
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
