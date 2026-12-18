/*
  Author: Runor Ewhro
  description: scores builds in one scenario cell, for every path of the scorer: in this isolate (scoreScenarioGroup,
               one program per program key), or in local dev on tools/local-scorer.mjs (LOCAL_SCORER_URL), because
               long anchor work blocks workerd.
*/

import { cardBuildStats, scenarioFiles, scoreScenarioGroup, type ScenarioScore, type ScoreDetail } from '@lb/scoring'
import { scenarioParts } from '@lb/contract/ruleset'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { getRuleset } from '../db/rulesets.ts'
import type { ScorerEnv } from '../env.ts'
import type { CellTiming, Lane } from '../shared/board.ts'
import { scenarioIdOf } from '../shared/messages.ts'
import { packStats } from '../shared/statsPack.ts'
import { loadScoringSession, programNamespaces, scoringContext, substituted, type ScorerServices } from './session.ts'

// thrown when the local scorer does not respond; the message is sent again as a new one (queue.ts)
export class LocalScorerUnavailable extends Error {
  constructor(url: string) {
    super(`local scorer not reachable at ${url}`)
    this.name = 'LocalScorerUnavailable'
  }
}

// the local scorer's url in local dev, unless a test substitutes the engine
export const nodeScorer = (env: Pick<ScorerEnv, 'LOCAL_SCORER_URL'>, services: ScorerServices): string | null =>
  env.LOCAL_SCORER_URL && !substituted(services) ? env.LOCAL_SCORER_URL : null

// share of builds with a shared program that also generate their own for comparison (LB_PROGRAM_CHECK)
const PROGRAM_CHECK = 0.02

// share of builds measured by a group's compiled program that are also replayed to check it (LB_DAMAGE_CHECK)
const DAMAGE_CHECK = 0.02

// a setting parsed as a share (0 to 1), else `fallback`
const shareOf = (setting: string | undefined, fallback: number) => {
  const value = Number(setting)
  return setting != null && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback
}

// a scenario cell: its ruleset and the scenario id within it ('<resonator>:<team>:<weapon>')
export interface CellTarget {
  rid: string
  key: string
}

export interface ScoreOptions {
  detail: ScoreDetail
  // the lane, for the local scorer's queue: interactive work runs before bulk work
  lane: Lane
  // whether to sample-check reused programs and compiled measures (LB_PROGRAM_CHECK, LB_DAMAGE_CHECK), for groups only
  checks: boolean
}

// the builds' scores in the cell, in order, and the place they ran
export async function scoreBuilds(env: ScorerEnv, target: CellTarget, snapshots: BuildSnapshot[], options: ScoreOptions,
  services: ScorerServices = {}): Promise<{ scores: ScenarioScore[]; runner: 'node' | 'worker' }> {
  const checks = options.checks ? { programCheck: shareOf(env.LB_PROGRAM_CHECK, PROGRAM_CHECK), damageCheck: shareOf(env.LB_DAMAGE_CHECK, DAMAGE_CHECK) } : {}
  const local = nodeScorer(env, services)
  if (local) return { scores: await scoreInNode(env, local, target, snapshots, { ...options, ...checks }), runner: 'node' }
  const session = await loadScoringSession(env, target.rid, scenarioIdOf(target))
  const def = session.ruleset.defById.get(scenarioIdOf(target))
  if (!def) throw new Error(`scenario ${scenarioIdOf(target)} is not in ruleset ${target.rid}`)
  // start reading its plan, members' data and anchors in parallel
  session.ruleset.prefetch(scenarioFiles(session.ruleset, def))
  const context = await scoringContext(env, session, services)
  return { scores: await scoreScenarioGroup(snapshots, def, context, { ...checks, detail: options.detail }), runner: 'worker' }
}

// local dev only: POST /score to tools/local-scorer.mjs, which scores the builds on one node thread
async function scoreInNode(env: ScorerEnv, url: string, target: CellTarget, snapshots: BuildSnapshot[],
  options: Omit<ScoreOptions, 'checks'> & { programCheck?: number; damageCheck?: number }): Promise<ScenarioScore[]> {
  const ruleset = await getRuleset(env.LB, target.rid)
  if (!ruleset) throw new Error(`ruleset ${target.rid} is not published`)
  let response: Response
  try {
    response = await fetch(`${url}/score`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rulesetId: target.rid, manifestSha256: ruleset.manifest_sha256, scenarioId: scenarioIdOf(target), snapshots,
        ...options, programNamespaces: Object.fromEntries(await programNamespaces(env)) }) })
  } catch {
    throw new LocalScorerUnavailable(url)
  }
  if (!response.ok) throw new Error(`local scorer: ${response.status} ${await response.text()}`)
  return await response.json() as ScenarioScore[]
}

// the submitted build's own stats, packed, with its drawn weapon or the cell's, for the card until a cell scores.
// null when the card cannot be rebuilt; undefined when rebuilding failed, which leaves the stored stats unchanged
export async function cardStats(env: ScorerEnv, target: CellTarget, snapshot: BuildSnapshot): Promise<Uint8Array | null | undefined> {
  try {
    await loadScoringSession(env, target.rid)
    const stats = await cardBuildStats(snapshot, scenarioParts(target.key).weaponId)
    return stats ? packStats(stats) : null
  } catch {
    return undefined
  }
}

// a score's timing for the board's health and cost ordering. `wallMs` is the build's share of the wall span; `ms` is
// the node thread's clock, or in a worker, whose clock advances only on i/o, the wall share
export function timingOf(score: ScenarioScore, lane: Lane, runner: 'node' | 'worker', wallMs: number): CellTiming {
  return {
    lane, runner, wallMs,
    ms: runner === 'node' && score.timing?.total != null ? Math.round(score.timing.total) : wallMs,
    stages: score.timing ? JSON.stringify(Object.fromEntries(Object.entries(score.timing).map(([stage, ms]) => [stage, Math.round(ms)]))) : null,
    anchorSource: score.anchorSource,
  }
}
