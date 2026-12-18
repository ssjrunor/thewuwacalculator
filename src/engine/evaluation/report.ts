/*
  Author: Runor Ewhro
  description: builds evaluation alternatives, reports, and rotation-facing results.
*/
import type { EchoInstance, ResRuntime } from '@/domain/entities/runtime';
import type { EnemyProfile } from '@/domain/entities/appState';
import { ECHO_MAIN_STATS, ECHO_SIDE_STATS } from '@/data/gameData/catalog/echoStats';
import { getEchoById, listChsByCos } from '@/data/catalog/echoCatalogService';
import { encEchoRows } from '@/engine/search/encode/echoes';
import { mkSuggMainEc, mkRotSuggCtx } from '@/engine/suggestions/shared';
import type { SuggestContext } from '@/engine/suggestions/types';
import { scoreStats } from '@/engine/evaluation/scoring';
import { getResSeedBy } from '@/data/catalog/resonatorSeedService';
import { listResRttn } from '@/data/catalog/gameDataService';
import { cloneRotationNodes } from '@/domain/entities/inventoryStorage';
import { makeEvaluationCostPlans } from './costPlans';
import { applySetPlan, prepSetPlanFsb } from '@/engine/suggestions/mutate';
import { getEchoSetDe } from '@/data/gameData/echoSets/effects';
import { evaluationSetConditions } from '@/engine/evaluation/setStatePolicy';
import { buildSetRows, type DynamicSetStatePart } from '@/engine/search/encode/sets';
import type { SntSetConds } from '@/domain/entities/sonataSetConditionals';
import type { EvaluationAlternative, EvaluationReportOpts, EvaluationReportSections, EvaluationRotationSummary, EvaluationSetSummary, BuildEvaluation, BuildEvaluationReport, DefRotEvaluationIn } from './types.ts';
import { ENERGY_REGEN, scorePercent, scorePercentX100 } from './stats.ts';
import { cloneEchoSlot, makeSetSummary, preservedMainEchoFor, retainsUtilityPlan, utilityPlanFor } from './echoDiscovery.ts';
import { assembleEvaluation, equippedFeatureBreakdown, evaluateEquippedDamage, evaluationErTarget, buildEvaluation, buildEvaluationAnchors, type EvaluationCancelCheck, type EvaluationAnchors, type BuildEvaluationOptions } from './search.ts';
import { repairEnergyRegen, type ErRepairResult } from './erRepair.ts';
import { makeEvaluationKey } from '@/engine/evaluation/buildEvaluationKey';
import { getGameDataMode } from '@/data/gameData';
import { EVALUATION_ANCHOR_CACHE_REVISION, loadPersistedAnchors, persistAnchor } from './anchorStore.ts';
import type { RotationNode } from '@/domain/gameData/contracts'
import type { RotationCombatSetup } from '@/engine/pipeline'



export function cloneEchoes(equipped: Array<EchoInstance | null>): Array<EchoInstance | null> {
  return equipped.map((echo) => echo ? cloneEchoSlot(echo) : null)
}

// the cache of 0%/100%/200% anchors, the expensive part of an evaluation, keyed by every input that changes them, so
// an edit to the equipped build's substats, main stats or non-utility sets only scores the live build again. it is
// mirrored to IndexedDB (anchorStore) across worker teardown and reloads, and an lru limits the stored snapshots,
// which include the generated builds
const MAX_ANCHOR_CACHE_ENTRIES = 2
const anchorCache = new Map<string, EvaluationAnchors>()

const DEFAULT_REPORT_SECTIONS: EvaluationReportSections = {
  rotationFeatures: true,
  upgradePaths: true,
  echoStatsTable: true,
  evaluationTargets: true,
}

function resolveReportSections(options: EvaluationReportOpts = {}): EvaluationReportSections {
  return {
    rotationFeatures: options.sections?.rotationFeatures ?? DEFAULT_REPORT_SECTIONS.rotationFeatures,
    upgradePaths: options.sections?.upgradePaths ?? DEFAULT_REPORT_SECTIONS.upgradePaths,
    echoStatsTable: options.sections?.echoStatsTable ?? DEFAULT_REPORT_SECTIONS.echoStatsTable,
    evaluationTargets: options.sections?.evaluationTargets ?? DEFAULT_REPORT_SECTIONS.evaluationTargets,
  }
}

function reportBuildOptions(options: EvaluationReportOpts = {}): BuildEvaluationOptions {
  const sections = resolveReportSections(options)
  return {
    includeFeatures: sections.rotationFeatures,
    includeStatRows: sections.echoStatsTable,
    includeEvaluationTargets: sections.evaluationTargets,
    includeInvariantStats: sections.evaluationTargets,
  }
}

function touchAnchors(key: string): EvaluationAnchors | undefined {
  const cached = anchorCache.get(key)
  if (cached) {
    anchorCache.delete(key)
    anchorCache.set(key, cached)
  }
  return cached
}

// in-memory lru insert, for new anchors and for entries read from disk, which are not written back
function cacheAnchors(key: string, anchors: EvaluationAnchors): EvaluationAnchors {
  anchorCache.delete(key)
  anchorCache.set(key, anchors)
  while (anchorCache.size > MAX_ANCHOR_CACHE_ENTRIES) {
    const oldest = anchorCache.keys().next().value
    if (!oldest) break
    anchorCache.delete(oldest)
  }
  return anchors
}

// cache a newly computed bundle and mirror it to disk for later sessions
function rememberAnchors(key: string, anchors: EvaluationAnchors): EvaluationAnchors {
  cacheAnchors(key, anchors)
  persistAnchor(key, anchors)
  return anchors
}

// load persisted anchors into the in-memory cache once before the first search, at the worker boundary, because
// compute is synchronous. insert oldest first for lru order; entries computed this session take precedence
let anchorHydration: Promise<void> | null = null
export function ensureAnchorStoreHydrated(): Promise<void> {
  if (!anchorHydration) {
    anchorHydration = loadPersistedAnchors()
      .then((entries) => {
        for (const [key, anchors] of entries) {
          if (!anchorCache.has(key)) {
            cacheAnchors(key, anchors)
          }
        }
      })
      .catch(() => { /* persistence is best-effort; ignore load failures */ })
  }
  return anchorHydration
}

// the anchor search key: runtime state and team composition without nested echo instances, because the equipped
// echoes reach the anchors only through the channels below
function stripEchoesForAnchorKey(runtime: ResRuntime): ResRuntime {
  return {
    ...runtime,
    build: {
      ...runtime.build,
      echoes: [],
    },
    teamRuntimes: runtime.teamRuntimes.map((member) => member ? {
      ...member,
      build: {
        ...member.build,
        echoes: [],
      },
    } : null) as ResRuntime['teamRuntimes'],
  }
}

function stripContextEchoesForAnchorKey(ctx: SuggestContext): SuggestContext {
  return {
    ...ctx,
    runtime: stripEchoesForAnchorKey(ctx.runtime),
    effectContext: {
      ...ctx.effectContext,
      sourceRuntime: stripEchoesForAnchorKey(ctx.effectContext.sourceRuntime),
      targetRuntime: stripEchoesForAnchorKey(ctx.effectContext.targetRuntime),
      activeRuntime: ctx.effectContext.activeRuntime
        ? stripEchoesForAnchorKey(ctx.effectContext.activeRuntime)
        : undefined,
    },
  }
}

export function evaluationAnchorCacheKey(
  ctx: SuggestContext,
  runtime: ResRuntime,
  enemy: EnemyProfile,
): string {
  const equipped = runtime.build.echoes
  const utilityPlan = utilityPlanFor(equipped)
  return makeEvaluationKey({
    kind: 'evaluation-anchors',
    revision: EVALUATION_ANCHOR_CACHE_REVISION,
    gameDataMode: getGameDataMode(),
    // the key uses the suggestion context's compiled team effects and excludes runtimesById, whose teammate echo stats
    // are not read by the anchor search
    context: stripContextEchoesForAnchorKey(ctx),
    runtime: stripEchoesForAnchorKey(runtime),
    enemy,
    // the equipped build's inputs to the anchors:
    targetEr: evaluationErTarget(ctx, equipped),
    utility: utilityPlan
      .map((entry) => `${entry.setId}:${entry.pieces}`)
      .sort(),
    utilityStates: utilityStateSignature(runtime, utilityPlan),
    mainEcho: preservedMainEchoFor(equipped)?.id ?? null,
  })
}

function utilityStateParts(utilityPlan: ReturnType<typeof utilityPlanFor>): DynamicSetStatePart[] {
  return utilityPlan.flatMap((entry) => {
    const set = getEchoSetDe(entry.setId)
    if (!set || entry.pieces !== set.setMax) return []
    return Object.keys(set.states).map((partKey) => ({ setId: entry.setId, partKey }))
  })
}

function utilityStateSignature(
  runtime: ResRuntime,
  utilityPlan: ReturnType<typeof utilityPlanFor>,
): string[] {
  return utilityStateParts(utilityPlan)
    .map((part) => {
      const key = `echoSet:${part.setId}:bonus:${part.partKey}`
      return `${key}:${String(runtime.state.controls[key] ?? '')}`
    })
    .sort()
}

function withUtilitySetRows(
  ctx: SuggestContext,
  runtime: ResRuntime,
  setConds: SntSetConds,
  utilityPlan: ReturnType<typeof utilityPlanFor>,
): SuggestContext {
  const dynamicStateParts = utilityStateParts(utilityPlan)
  if (dynamicStateParts.length === 0) {
    return ctx
  }

  return {
    ...ctx,
    ...(ctx.mode === 'rotation' && ctx.candidatePlan ? {
      candidatePlan: { ...ctx.candidatePlan, setControls: {
        ...ctx.candidatePlan.setControls,
        ...Object.fromEntries(dynamicStateParts.map(({ setId, partKey }) => {
          const key = `echoSet:${setId}:bonus:${partKey}`
          return [key, runtime.state.controls[key]]
        })),
      } },
    } : {}),
    setConstLut: buildSetRows(runtime, setConds, { dynamicStateParts }),
  }
}

// build an evaluation, reusing cached anchors for unchanged anchor inputs. `runtime` is the evaluation runtime
// (default rotation), so user rotation edits share one cache entry
function cachedEvaluationAnchors(
  ctx: SuggestContext,
  runtime: ResRuntime,
  enemy: EnemyProfile,
  checkCancel?: EvaluationCancelCheck,
): EvaluationAnchors | null {
  const equipped = runtime.build.echoes
  const key = evaluationAnchorCacheKey(ctx, runtime, enemy)
  const cached = touchAnchors(key)
  if (cached) return cached
  const anchors = buildEvaluationAnchors(ctx, equipped, checkCancel)
  if (!anchors) return null
  return rememberAnchors(key, anchors)
}

export function scoreEchoAlternative(
  ctx: SuggestContext,
  equipped: Array<EchoInstance | null>,
): { damage: number; sets: EvaluationSetSummary[] } | null {
  const echoes = equipped.filter((echo): echo is EchoInstance => echo != null)
  if (echoes.length === 0) {
    return null
  }

  const mainEchoBuffs = mkSuggMainEc(ctx, equipped)
  const { stats, sets, kinds } = encEchoRows(echoes, ctx.selectedSkill, 'self')
  const comboIds = Int32Array.from(echoes.map((_, index) => index))
  const mainIndex = Math.max(0, echoes.findIndex((echo) => echo.mainEcho))
  return {
    damage: scoreStats(ctx, stats, sets, kinds, comboIds, mainEchoBuffs, mainIndex, echoes),
    sets: makeSetSummary(sets, echoes),
  }
}

export function pushAlternative(
  alternatives: EvaluationAlternative[],
  ctx: SuggestContext,
  evaluation: BuildEvaluation,
  baseDamage: number,
  currentScore: number,
  echoes: Array<EchoInstance | null>,
  meta: Pick<EvaluationAlternative,
    | 'kind'
    | 'operation'
    | 'cost'
    | 'from'
    | 'to'
    | 'fromPrimary'
    | 'toPrimary'
    | 'fromSecondaryKey'
    | 'toSecondaryKey'
    | 'fromSets'
    | 'toSets'
  >,
): void {
  const result = scoreEchoAlternative(ctx, echoes)
  if (!result) {
    return
  }

  const score = scorePercentX100(result.damage, evaluation)
  alternatives.push({
    ...meta,
    fromSets: meta.fromSets?.map((set) => ({ ...set })),
    toSets: meta.toSets?.map((set) => ({ ...set })) ?? result.sets.map((set) => ({ ...set })),
    damage: result.damage,
    damageDelta: result.damage - baseDamage,
    damageDeltaPct: baseDamage > 0 ? ((result.damage - baseDamage) / baseDamage) * 100 : 0,
    score,
    scoreDelta: score - currentScore,
  })
}

export function buildEvaluationAlternatives(
  inputCtx: SuggestContext,
  equipped: Array<EchoInstance | null>,
  evaluation: BuildEvaluation,
  limit?: number,
  checkCancel?: EvaluationCancelCheck,
): EvaluationAlternative[] {
  const ctx = inputCtx
  const resultLimit = typeof limit === 'number' ? Math.max(0, Math.floor(limit)) : 12
  if (resultLimit === 0) return []
  // alternatives are ranked after scoring with a small deterministic evaluation budget, which simulates a few of the
  // legal swaps
  const evaluationLimit = Math.max(24, Math.min(96, resultLimit * 6))
  let evaluations = 0
  const takeEvaluation = (): boolean => {
    if (evaluations >= evaluationLimit) return false
    evaluations += 1
    return true
  }
  const baseDamage = evaluation.userDamage
  const currentScore = evaluation.percent * 100
  const alternatives: EvaluationAlternative[] = []
  const preservesEr = evaluationErTarget(ctx, equipped) > 0

  for (let slotIndex = 0; slotIndex < equipped.length; slotIndex += 1) {
    checkCancel?.()
    const echo = equipped[slotIndex]
    if (!echo) {
      continue
    }

    const cost = getEchoById(echo.id)?.cost ?? 0
    const secondary = ECHO_SIDE_STATS[cost]
    if (!secondary) {
      continue
    }
    if (preservesEr && echo.mainStats.primary.key === ENERGY_REGEN) {
      continue
    }
    const legalMains = Object.entries(ECHO_MAIN_STATS[cost] ?? {})
    for (const [key, value] of legalMains) {
      checkCancel?.()
      if (key === echo.mainStats.primary.key && value === echo.mainStats.primary.value) {
        continue
      }
      if (!takeEvaluation()) break

      const nextEchoes = cloneEchoes(equipped)
      const nextEcho = nextEchoes[slotIndex]
      if (!nextEcho) {
        continue
      }
      nextEcho.mainStats.primary = { key, value }
      nextEcho.mainStats.secondary = { ...secondary }
      pushAlternative(alternatives, ctx, evaluation, baseDamage, currentScore, nextEchoes, {
        kind: 'mainStatSwap',
        operation: 'swap',
        cost,
        from: echo.mainStats.primary.key,
        to: key,
        fromPrimary: { ...echo.mainStats.primary },
        toPrimary: { key, value },
        fromSecondaryKey: echo.mainStats.secondary.key,
        toSecondaryKey: secondary.key,
      })
    }
    if (evaluations >= evaluationLimit) break
  }

  const emptySlot = equipped.findIndex((echo) => echo == null)
  if (emptySlot >= 0) {
    const equippedEchoes = equipped.filter((echo): echo is EchoInstance => echo != null)
    const forcedMainEcho = equippedEchoes.find((echo) => echo.mainEcho) ?? null
    const forcedMainCost = forcedMainEcho ? getEchoById(forcedMainEcho.id)?.cost ?? null : null
    const currentCosts = equippedEchoes
      .map((echo) => getEchoById(echo.id)?.cost ?? 0)
      .filter((cost) => cost > 0)
    const validPlans = makeEvaluationCostPlans(forcedMainCost)
    // id|set uniqueness follows the in-game piece rule; the same id remains available in a different set
    const usedKeys = new Set(equippedEchoes.map((echo) => `${echo.id}|${echo.set}`))
    const setCounts = new Map<number, number>()
    for (const echo of equippedEchoes) {
      if (echo.set > 0) {
        setCounts.set(echo.set, (setCounts.get(echo.set) ?? 0) + 1)
      }
    }
    const preferredSet = [...setCounts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]?.[0] ?? 0

    const isSubsetOfPlan = (costs: number[], plan: number[]) => {
      const remaining = [...plan]
      for (const cost of costs) {
        const index = remaining.indexOf(cost)
        if (index < 0) return false
        remaining.splice(index, 1)
      }
      return true
    }

    for (const cost of Object.keys(ECHO_MAIN_STATS).map(Number).sort((left, right) => right - left)) {
      checkCancel?.()
      if (!validPlans.some((plan) => isSubsetOfPlan([...currentCosts, cost], plan))) {
        continue
      }

      const definitions = listChsByCos(cost)
      const definition = definitions.find((entry) => (
        preferredSet > 0 && entry.sets.includes(preferredSet) && !usedKeys.has(`${entry.id}|${preferredSet}`)
      )) ?? definitions.find((entry) => !usedKeys.has(`${entry.id}|${entry.sets[0] ?? 0}`))
        ?? definitions.find((entry) => preferredSet > 0 && entry.sets.includes(preferredSet))
        ?? definitions[0]
      const secondary = ECHO_SIDE_STATS[cost]
      if (!definition || !secondary) {
        continue
      }
      const set = preferredSet > 0 && definition.sets.includes(preferredSet)
        ? preferredSet
        : (definition.sets[0] ?? 0)

      for (const [key, value] of Object.entries(ECHO_MAIN_STATS[cost] ?? {})) {
        checkCancel?.()
        if (!takeEvaluation()) break
        const nextEchoes = cloneEchoes(equipped)
        nextEchoes[emptySlot] = {
          uid: `evaluation-alternative-${cost}-${key}`,
          id: definition.id,
          set,
          mainEcho: false,
          mainStats: {
            primary: { key, value },
            secondary: { ...secondary },
          },
          substats: {},
        }
        pushAlternative(alternatives, ctx, evaluation, baseDamage, currentScore, nextEchoes, {
          kind: 'mainStatAdd',
          operation: 'add',
          cost,
          from: null,
          to: key,
          fromPrimary: null,
          toPrimary: { key, value },
          fromSecondaryKey: null,
          toSecondaryKey: secondary.key,
        })
      }
      if (evaluations >= evaluationLimit) break
    }
  }

  const equippedEchoes = equipped.filter((echo): echo is EchoInstance => echo != null)
  if (equippedEchoes.length > 0) {
    const requiredUtilityPlan = utilityPlanFor(equipped)
    const activeSets = evaluation.builds.active.sets
    const activeSetSig = activeSets.map((set) => `${set.setId}:${set.pieces}`).join('|')
    const forcedMainEcho = equippedEchoes.find((echo) => echo.mainEcho) ?? null
    const seenPlans = new Set<string>()
    const targetPlans = [
      evaluation.builds.referenceBuild.sets,
      evaluation.builds.maximumBuild.sets,
    ]
    const isFeasible = prepSetPlanFsb(equippedEchoes)

    for (const targetPlan of targetPlans) {
      checkCancel?.()
      const setPlan = targetPlan.map((set) => ({ setId: set.setId, pieces: set.pieces }))
      if (setPlan.length === 0) continue
      if (!retainsUtilityPlan(setPlan, requiredUtilityPlan)) continue
      if (!isFeasible(setPlan)) continue
      const nextEchoes = applySetPlan(setPlan, equippedEchoes)
        .filter((echo): echo is EchoInstance => echo != null)
      if (nextEchoes.length !== equippedEchoes.length) continue
      if (new Set(nextEchoes.map((echo) => `${echo.id}|${echo.set}`)).size !== nextEchoes.length) continue
      if (forcedMainEcho && !nextEchoes.some((echo) => echo.mainEcho && echo.id === forcedMainEcho.id)) continue

      const { sets } = encEchoRows(nextEchoes, ctx.selectedSkill, 'self')
      const nextSets = makeSetSummary(sets, nextEchoes)
      if (!retainsUtilityPlan(nextSets, requiredUtilityPlan)) continue
      const nextSetSig = nextSets.map((set) => `${set.setId}:${set.pieces}`).join('|')
      if (nextSetSig === activeSetSig || seenPlans.has(nextSetSig)) continue
      seenPlans.add(nextSetSig)

      pushAlternative(alternatives, ctx, evaluation, baseDamage, currentScore, nextEchoes, {
        kind: 'sonataSet',
        operation: 'set',
        cost: 0,
        from: activeSetSig || null,
        to: nextSetSig || null,
        fromPrimary: null,
        toPrimary: null,
        fromSecondaryKey: null,
        toSecondaryKey: null,
        fromSets: activeSets,
        toSets: nextSets,
      })
    }
  }

  const byTransition = new Map<string, EvaluationAlternative>()
  for (const alternative of alternatives) {
    const transition = alternative.kind === 'sonataSet'
      ? `set:${alternative.from ?? 'none'}:${alternative.to ?? 'none'}`
      : [
          alternative.operation,
          alternative.cost,
          alternative.fromPrimary?.key ?? 'none',
          alternative.fromSecondaryKey ?? 'none',
          alternative.toPrimary?.key ?? 'none',
          alternative.toSecondaryKey ?? 'none',
        ].join(':')
    const existing = byTransition.get(transition)
    if (!existing || alternative.damageDelta > existing.damageDelta) {
      byTransition.set(transition, alternative)
    }
  }

  const sorted = [...byTransition.values()]
    .sort((left, right) => right.damageDelta - left.damageDelta || right.scoreDelta - left.scoreDelta)
  return sorted.slice(0, resultLimit)
}

export function buildEvaluationReport(
  inputCtx: SuggestContext,
  equipped: Array<EchoInstance | null>,
  options: EvaluationReportOpts = {},
  existingAnchors?: EvaluationAnchors | null,
  rotation: EvaluationRotationSummary | null = null,
  checkCancel?: EvaluationCancelCheck,
): BuildEvaluationReport | null {
  const ctx = inputCtx
  const sections = resolveReportSections(options)
  const evaluation = existingAnchors
    ? assembleEvaluation(ctx, equipped, existingAnchors, reportBuildOptions(options))
    : buildEvaluation(ctx, equipped, undefined, reportBuildOptions(options), checkCancel)
  if (!evaluation) {
    return null
  }

  return {
    evaluation,
    alternatives: sections.upgradePaths
      ? buildEvaluationAlternatives(ctx, equipped, evaluation, options.alternativesLimit, checkCancel)
      : [],
    rotation,
  }
}

function prepareRotationEvaluation(input: Omit<DefRotEvaluationIn, 'simulation'>, program?: {
  items: RotationNode[]; combatSetup?: RotationCombatSetup
}) {
  const { runtime, enemy, runtimesById } = input
  const seed = getResSeedBy(runtime.id)
  if (!seed) {
    return null
  }

  const defaultRotation = program ? { id: 'program', label: 'Program', items: program.items }
    : seed.rotations?.[0] ?? listResRttn(runtime.id)[0] ?? null
  if (!defaultRotation?.items.length) {
    return null
  }

  const evaluationRuntime: ResRuntime = {
    ...runtime,
    rotation: {
      ...runtime.rotation,
      sequence: cloneRotationNodes(defaultRotation.items),
    },
  }
  const utilityPlan = utilityPlanFor(runtime.build.echoes)
  const setConds = evaluationSetConditions(runtime.id, {
    preservedUtilityPlan: utilityPlan,
    preservedUtilityControls: runtime.state.controls,
  })

  const context = mkRotSuggCtx({
    scenarioId: input.scenarioId,
    memberId: input.memberId,
    runtime: evaluationRuntime,
    seed,
    enemy,
    runtimesById: { ...runtimesById, [runtime.id]: runtime },
    selectedTargets: {},
    combatSetup: program?.combatSetup,
    preserveEchoStateChanges: Boolean(program),
    setConds,
    tgtFeatId: null,
    rotationMode: true,
  })

  if (!context) {
    return null
  }

  const evaluationContext = withUtilitySetRows(context, evaluationRuntime, setConds, utilityPlan)
  return { evaluationContext, evaluationRuntime, defaultRotation }
}

// saved programs use the app's standard ER, utility-gear, anchor search and team-damage evaluator; only the selected
// rotation changes
export function evaluateProgramBuild(input: Omit<DefRotEvaluationIn, 'simulation'>,
  program: { items: RotationNode[]; combatSetup?: RotationCombatSetup }, checkCancel?: EvaluationCancelCheck,
  options: { cacheAnchors?: boolean } = {}) {
  const prepared = prepareRotationEvaluation(input, program)
  if (!prepared) return null
  const { evaluationContext, evaluationRuntime } = prepared
  const damage = evaluateEquippedDamage(evaluationContext, input.runtime.build.echoes)
  const anchors = options.cacheAnchors === false
    ? buildEvaluationAnchors(evaluationContext, evaluationRuntime.build.echoes, checkCancel)
    : cachedEvaluationAnchors(evaluationContext, evaluationRuntime, input.enemy, checkCancel)
  if (!anchors) return null
  return { damage, score: 100 * scorePercent(damage, anchors.baselineDamage, anchors.referenceDamage, anchors.maximumDamage),
    anchors: { baselineDamage: anchors.baselineDamage, benchDamage: anchors.referenceDamage, perfectDamage: anchors.maximumDamage } }
}

// the equipped build's damage and final energy regen on a program, without an anchor search, for anchors made
// elsewhere (the offline anchor generator). with `erRequirement`, a build below it is repaired first
// (measureProgramDamage, assuming the reference build's buffs), and the values are the repaired build's, with
// `repair` listing the changes
export function evaluateProgramDamage(input: Omit<DefRotEvaluationIn, 'simulation'>,
  program: { items: RotationNode[]; combatSetup?: RotationCombatSetup },
  erRequirement?: ErRequirement | null) {
  const prepared = prepareProgramEvaluation(input, program)
  return prepared ? measureProgramDamage(prepared, input.runtime.build.echoes, erRequirement) : null
}

// an evaluation context for one program, built as in evaluateProgramDamage, for measuring any number of builds
export type ProgramEvaluation = NonNullable<ReturnType<typeof prepareRotationEvaluation>>

// the program's evaluation context for `input`; evaluateProgramDamage's first half
export function prepareProgramEvaluation(input: Omit<DefRotEvaluationIn, 'simulation'>,
  program: { items: RotationNode[]; combatSetup?: RotationCombatSetup }): ProgramEvaluation | null {
  return prepareRotationEvaluation(input, program)
}

// hash of prepareProgramEvaluation's inputs, without the subject's echoes except their utility set plan
// (prepareRotationEvaluation), and without the subject's rotation, which the program replaces; builds with equal keys
// can share one context
export function programEvaluationKey(input: Omit<DefRotEvaluationIn, 'simulation'>,
  program: { items: RotationNode[]; combatSetup?: RotationCombatSetup }): string {
  const { runtime, runtimesById } = input
  // exclude each teammate runtime's compact copy of the team with the subject's echoes, which is read only for members
  // missing from runtimesById (runtimeAdapters.ts). a teammate's rotation is the scenario program with its default
  // sequence (scenarioRuntime.ts projectedRotation), arrays shared by every build of a scenario, so each is keyed
  // once by identity (itemsKey)
  const withoutSubject = (other: ResRuntime): ResRuntime => ({ ...other, rotation: rotationKey(other.rotation),
    teamRuntimes: other.teamRuntimes.map((member) =>
      member?.id === runtime.id ? { ...member, build: { ...member.build, echoes: [] } } : member) as ResRuntime['teamRuntimes'] })
  return makeEvaluationKey({ ...input,
    runtimesById: Object.fromEntries(Object.entries(runtimesById).map(([id, other]) => [id, other.id === runtime.id ? null : withoutSubject(other)])),
    runtime: { ...runtime, rotation: null,
      build: { ...runtime.build, echoes: null, utilityPlan: utilityPlanFor(runtime.build.echoes) } }, program: programKey(program) })
}

// the key of a program's items, which builds sharing one program (read-only, rebaseInterpretation) compute once
const itemKeys = new WeakMap<RotationNode[], string>()

function itemsKey(items: RotationNode[]): string {
  let key = itemKeys.get(items)
  if (key == null) itemKeys.set(items, key = makeEvaluationKey(items))
  return key
}

function programKey(program: { items: RotationNode[]; combatSetup?: RotationCombatSetup }) {
  return { items: itemsKey(program.items), combatSetup: program.combatSetup }
}

// a rotation with each node list replaced by its key: equal content has equal keys, and a shared list is walked once
function rotationKey(rotation: ResRuntime['rotation']): ResRuntime['rotation'] {
  if (!rotation) return rotation
  const keyed: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(rotation)) {
    keyed[field] = Array.isArray(value) ? { nodes: itemsKey(value as RotationNode[]) } : value
  }
  return keyed as unknown as ResRuntime['rotation']
}

// a build's damage and final energy regen on a prepared program; a compiled measure also returns the subject's own
// damage as in a run's breakdown (`dpr`: tune breaks included, loops per run), and the replay does not
export interface ProgramMeasurement { damage: number; energyRegen: number; dpr?: number }
// how a prepared program measures a build: replayed (replayMeasure) or compiled (compiledMeasure.ts)
export type ProgramMeasure = (echoes: Array<EchoInstance | null>) => ProgramMeasurement

// the program replayed for the build: the exact measure that others are checked against
export function replayMeasure(prepared: ProgramEvaluation): ProgramMeasure {
  const ctx = prepared.evaluationContext
  return (candidate) => ({ damage: evaluateEquippedDamage(ctx, candidate), energyRegen: evaluationErTarget(ctx, candidate) })
}

// a case's energy regen requirement: the reference build's character screen energy regen (`target`, with `below` its
// float tolerance) plus the in-fight energy regen of its runtime buffs (`buff`)
export interface ErRequirement { target: number; below: number; buff: number }

// a build's damage and final energy regen on a prepared program, repaired when it is short of `erRequirement` in the
// fight (erRepair.ts: the repaired energy regen, and the damage after its payment). `measure` takes every
// measurement, including the repair's candidates, and defaults to the replay. `fightEnergyRegen` (leaderboard/run.ts)
// runs only when the build's own buffs change the result; without it, the reference build's buffs are assumed.
// example: a requirement of 200 in the fight and a build showing 100 with a 100 buff need no repair
export function measureProgramDamage(prepared: ProgramEvaluation, echoes: Array<EchoInstance | null>,
  erRequirement?: ErRequirement | null, measure: ProgramMeasure = replayMeasure(prepared),
  fightEnergyRegen?: () => number | null)
  : ProgramMeasurement & { repair: ErRepairResult | null; fightEnergyRegen?: number } {
  const ctx = prepared.evaluationContext
  const own = measure(echoes)
  if (!erRequirement) return { ...own, repair: null }
  // a build at the requirement plus the reference's buffs meets it from its character screen alone
  if (own.energyRegen >= erRequirement.below + erRequirement.buff) return { ...own, repair: null }
  const required = erRequirement.target + erRequirement.buff
  const fight = fightEnergyRegen?.() ?? null
  const buffs = fight != null ? fight - own.energyRegen : erRequirement.buff
  const measured = fight != null ? { fightEnergyRegen: fight } : {}
  // the character screen energy regen that meets the in-fight requirement with the build's own buffs
  const target = required - buffs
  const repaired = repairEnergyRegen(ctx, echoes, own.energyRegen, target, measure)
  if (!repaired) return { ...own, repair: null, ...measured }
  repaired.repair.required = required
  if (repaired.repair.short) return { ...own, repair: repaired, ...measured }
  return { damage: repaired.damage, energyRegen: repaired.energyRegen, repair: repaired, ...measured }
}

// calculate the equipped build first; only the returned grading operation reads reference anchors, so callers can
// publish damage before loading or searching them
export function prepareRotationBuildScore(input: Omit<DefRotEvaluationIn, 'simulation'>) {
  const prepared = prepareRotationEvaluation(input)
  if (!prepared) return null
  const { evaluationContext, evaluationRuntime } = prepared
  const userDamage = evaluateEquippedDamage(evaluationContext, input.runtime.build.echoes)
  return {
    userDamage,
    calculateSummary(checkCancel?: EvaluationCancelCheck): import('./buildEvaluationWorkerTypes').EvaluationSummary | null {
      const anchors = cachedEvaluationAnchors(evaluationContext, evaluationRuntime, input.enemy, checkCancel)
      return anchors ? {
        userDamage,
        percent: scorePercent(userDamage, anchors.baselineDamage, anchors.referenceDamage, anchors.maximumDamage),
        baselineDamage: anchors.baselineDamage,
        referenceDamage: anchors.referenceDamage,
        maximumDamage: anchors.maximumDamage,
      } : null
    },
    calculatePercent(checkCancel?: EvaluationCancelCheck): number | null {
      const anchors = cachedEvaluationAnchors(evaluationContext, evaluationRuntime, input.enemy, checkCancel)
      return anchors ? scorePercent(userDamage, anchors.baselineDamage, anchors.referenceDamage, anchors.maximumDamage) : null
    },
  }
}

// the build's damage on its resonator's default rotation, split by feature, without anchors, for pages that only
// display a build
export function rotationFeatureBreakdown(input: Omit<DefRotEvaluationIn, 'simulation'>) {
  const prepared = prepareRotationEvaluation(input)
  if (!prepared) return null
  const { damage, features } = equippedFeatureBreakdown(prepared.evaluationContext, input.runtime.build.echoes)
  return { damage, features, rotation: { id: prepared.defaultRotation.id, label: prepared.defaultRotation.label } }
}

export function rotationBuildEvaluationScore(input: DefRotEvaluationIn, checkCancel?: EvaluationCancelCheck) {
  if (!input.simulation) return null
  const prepared = prepareRotationBuildScore(input)
  if (!prepared) return null
  const percent = prepared.calculatePercent(checkCancel)
  return percent == null ? null : { userDamage: prepared.userDamage, percent }
}

export function rotationBuildEvaluationReport(
  input: DefRotEvaluationIn,
  options: EvaluationReportOpts = {},
  checkCancel?: EvaluationCancelCheck,
): BuildEvaluationReport | null {
  if (!input.simulation) return null
  const prepared = prepareRotationEvaluation(input)
  if (!prepared) return null
  const { evaluationContext, evaluationRuntime, defaultRotation } = prepared
  const anchors = cachedEvaluationAnchors(evaluationContext, evaluationRuntime, input.enemy, checkCancel)
  if (!anchors) return null
  const { runtime } = input
  const includeRotationDetails = options.sections?.rotationFeatures ?? true
  return buildEvaluationReport(
    evaluationContext,
    runtime.build.echoes,
    options,
    anchors,
    includeRotationDetails ? {
      id: defaultRotation.id,
      name: defaultRotation.label,
      resonatorId: runtime.id,
      items: cloneRotationNodes(defaultRotation.items),
    } : null,
    checkCancel,
  )
}
