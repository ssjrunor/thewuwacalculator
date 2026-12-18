/*
  Author: Runor Ewhro
  description: draws a leaderboard card from the team input stored with its score, with members at the peaks used for
               scoring. an unscored build draws the submitted build alone, with its own weapon and a pending score.
*/

import type { BuildDetailResponse, ScenarioCell, ScenarioSummary } from '@/domain/leaderboard/api'
import type { WeaponRole } from '@/domain/leaderboard/ruleset'
import { queryClient } from '@/shared/lib/queryClient'
import { lbq } from '../core/api/queries'
import { scoredMember, type ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { ResRuntime } from '@/domain/entities/runtime'
import type { CombatScenario } from '@/domain/entities/combatScenario'
import { ensureResonatorData } from '@/data/gameData/index'
import { getResSeedBy, resResBaseSt } from '@/data/catalog/resonatorSeedService'
import { getSntSetNam } from '@/data/gameData/catalog/sonataSets'
import { roverPairFor } from '@/domain/entities/roverGender'
import { ROVER_PAIR_ART } from '../core/game'
import { canonicalResonatorId } from '@/domain/rotationActions/identities'
import { cardScenarioInput, createScenario } from '@/engine/leaderboard/index'
import { mkActRt, mkPartRtLkp } from '@/engine/runtime/runtimeAdapters'
import { getBuildStats } from '@/engine/pipeline/buildStats'
import { getMaxEchoSc } from '@/engine/evaluation/echoScoring'
import { computeShowcaseStats } from '@/engine/evaluation/showcaseStats'
import { makeStatsView } from '@/modules/simulation/api/buildPresentation'
import { makeRailModel } from '@/modules/simulation/api/buildPresentation'
import { buildSonataPlan } from '@/modules/simulation/api/buildPresentation'
import type { BuildRailModel, ShowcaseBuildModel } from '@/modules/simulation/api/buildPresentation'

// an expected card display failure with a message safe to show in the build panel
export class CardBuildError extends Error {}

export interface CardBuild {
  scenario: CombatScenario
  runtime: ResRuntime
  partRts: Record<string, ResRuntime>
  rail: BuildRailModel
  showcase: ShowcaseBuildModel
}

// a cell's scoring input: the detail's own for the best cell, or a fetched one (GET /builds/:id/scenarios/:sid/input)
export function cardInput(detail: BuildDetailResponse, cell: ScenarioCell, input: ScenarioInput | null | undefined = detail.scoredInput): ScenarioInput {
  if (!input) throw new CardBuildError("can't draw this card yet")
  const scored = scoredMember(input)
  if (input.scenarioId !== cell.scenario.id || !scored || scored.role !== 'scored'
    || canonicalResonatorId(scored.resonatorId) !== canonicalResonatorId(detail.snapshot.resonator.id)
    || scored.weapon.id !== cell.scenario.weaponId) {
    throw new CardBuildError("can't draw this team and weapon yet")
  }
  return structuredClone(input)
}

export function loadCardBuild(detail: BuildDetailResponse, cell: ScenarioCell, input?: ScenarioInput | null): Promise<CardBuild> {
  return drawCard(detail, cardInput(detail, cell, input === undefined ? detail.scoredInput : input))
}

const ROLE_ORDER: WeaponRole[] = ['signature', 'primary', 'alternative', 'standard']

// the weapon of the board's top scenario, used for a card without one
function standInWeapon(scenarios: ScenarioSummary[], resonatorId: string): string | null {
  const own = scenarios.filter((scenario) => canonicalResonatorId(scenario.resonatorId) === canonicalResonatorId(resonatorId))
  own.sort((a, b) => a.teamRank - b.teamRank || ROLE_ORDER.indexOf(a.weaponRole) - ROLE_ORDER.indexOf(b.weaponRole))
  return own[0]?.weaponId ?? null
}

// the submitted build alone, before any score and for staff checks against the Kuro card (from a read's snapshot). a
// card without a weapon uses the board's top scenario weapon
export async function loadPendingCard(detail: Pick<BuildDetailResponse, 'buildId' | 'snapshot'>): Promise<CardBuild> {
  let fallback: string | null = null
  if (!detail.snapshot.weapon.id) {
    const live = await queryClient.fetchQuery(lbq.live()).catch(() => null)
    fallback = live ? standInWeapon(live.scenarios, detail.snapshot.resonator.id) : null
    if (!fallback) throw new CardBuildError('no weapon to draw with')
  }
  return drawCard(detail, cardScenarioInput(detail.snapshot, fallback))
}

async function drawCard(detail: Pick<BuildDetailResponse, 'buildId'>, input: ScenarioInput): Promise<CardBuild> {
  const ids = [...new Set(input.members.map(member => member.resonatorId))]
  await ensureResonatorData(ids)
  const scenario = createScenario({ ...input, scenarioId: `card:${detail.buildId}:${input.scenarioId}` })
  const runtime = mkActRt(scenario)
  if (!runtime) throw new CardBuildError("couldn't draw this build, sorry")
  const partRts = mkPartRtLkp(scenario)
  const seed = getResSeedBy(runtime.id)
  const stats = seed ? getBuildStats(runtime, resResBaseSt(seed, runtime.base.level)) : null
  const combat = computeShowcaseStats({ runtime, runtimesById: partRts, enemy: scenario.target, selectedTargets: {} })
  const model = makeRailModel(runtime.id, { actResId: runtime.id, runtime, partRtsById: partRts, initRtsById: partRts })
  // a rover teammate comes from the scenario, so the card shows both forms
  const rail = { ...model, teamSupports: model.teamSupports.map((mate) => roverPairFor(mate.id) ? { ...mate, ...ROVER_PAIR_ART } : mate) }
  const showcase: ShowcaseBuildModel = {
    combatStatsView: combat ? makeStatsView(runtime, combat) : null,
    buildStatsView: stats ? makeStatsView(runtime, stats) : null,
    charId: runtime.id,
    hasWeights: getMaxEchoSc(runtime.id) > 0,
    echoes: runtime.build.echoes,
    sonataSets: buildSonataPlan(runtime.build.echoes).map((entry) => ({
      setId: entry.id, pieces: entry.count, icon: entry.icon, name: getSntSetNam(entry.id),
    })),
  }
  return { scenario, runtime, partRts, rail, showcase }
}
