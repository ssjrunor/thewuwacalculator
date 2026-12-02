/*
  Author: Runor Ewhro
  description: scores individual echoes and full builds against
               character-specific stat priorities, and aggregates
               total echo stat contributions.
*/

import type { EchoInstance } from '@/domain/entities/runtime'
import { getEchoById } from '@/data/catalog/echoCatalogService'
import { getWeight, getWeightObj, getWeightSetKey } from '@/data/scoring/charStatWeights'
import {ECHO_MAIN_STATS, SUBSTAT_RANGES} from "@/data/gameData/catalog/echoStats.ts";
import { erScoreMode } from '@/engine/evaluation/energyRegenPolicy'

// ideal main/sub values used as the reference point for score normalization
const dlSubScrMap: Record<string, number> = {
  hpPercent: 30,
  atkPercent: 30,
  defPercent: 38,
  critRate: 22,
  critDmg: 44,
  energyRegen: 32,
  resonanceLiberation: 30,
  basicAtk: 30,
  resonanceSkill: 30,
  heavyAtk: 30,
}

// normalize a substat key into a score factor relative to crit damage max
function getSbstScr(key: string): number {
  const idealScore = SUBSTAT_RANGES[key]?.max
  const cdMax = SUBSTAT_RANGES.critDmg.max

  if (!idealScore) {
    return 0
  }

  return cdMax / idealScore
}

// normalize a main stat key into a score factor relative to crit damage ideal
function getMnstScr(key: string, cost: number): number {
  const idealScore = ECHO_MAIN_STATS[cost][key]
  const cdMax = dlSubScrMap.critDmg

  if (!idealScore) {
    return 0
  }

  return cdMax / idealScore
}

// flat rolls are converted to their percent-family equivalents for scoring
const FLAT_TO_PERCENT: Record<string, string> = {
  atkFlat: 'atkPercent',
  hpFlat: 'hpPercent',
  defFlat: 'defPercent',
}

// utility rolls satisfy build requirements and are excluded from echo quality:
// they are left out of earned points and the matching maximum. healing bonus is
// always utility. energy regen follows the resonator's policy: a damage kit
// scores it like any stat, and a dead kit keeps its slot in the maximum while
// its zero weight earns nothing.
function isUtilityStat(charId: string, key: string): boolean {
  if (key === 'energyRegen') return erScoreMode(charId) === 'utility'
  return key === 'healingBonus'
}

// character weight tables are immutable for the lifetime of a loaded catalog.
// cache the normalized ceiling because inventory, parser, and simulation rows
// otherwise recompute the same sort for every visible echo.
const maxEchoScoreCache = new Map<string, number>()
const mainWeightCeilingCache = new Map<string, number>()
const substatScoreScaleCache = new Map<string, number>()

export interface EchoMainStatScoreProfile {
  cacheKey: string
  charId: string
  weightsByCost: Record<number, Record<string, number>>
  bestByCost: Record<number, string[]>
  /** the fixed, legal 25-roll reference selected by the packed evaluator. */
  idealSubstatCounts?: Record<string, number>
  /** useful value ceilings for those rolls, excluding over-cap tails. */
  idealSubstatValues?: Record<string, number>
  /** main-stat multiplicities from the same five-echo reference build. */
  mainCountsByCost?: Record<number, Record<string, number>>
  /** concrete legal substat layout used to evaluate the reference. */
  referenceEchoes?: EchoInstance[]
}

// a simulation team needs at most three active member contexts. keep one spare
// for a just-switched target and bound retention during long modulation sessions.
const MAIN_STAT_PROFILE_LIMIT = 4
const mainStatProfiles = new Map<string, EchoMainStatScoreProfile>()
const activeMainStatProfileByChar = new Map<string, string>()
const mainStatProfileRevisionByChar = new Map<string, number>()
const mainStatProfileListenersByChar = new Map<string, Set<() => void>>()

export function activeMainStatProfile(charId: string): EchoMainStatScoreProfile | undefined {
  const activeKey = activeMainStatProfileByChar.get(charId)
  return activeKey ? mainStatProfiles.get(activeKey) : undefined
}

export interface EchoScoringReference {
  idealSubstatCounts: Record<string, number>
  idealSubstatValues: Record<string, number>
  mainCountsByCost: Record<number, Record<string, number>>
  referenceEchoes: EchoInstance[]
}

// expose the active reference as a copy so diagnostics and tests can explain
// exactly which legal five-echo target produces 100% without mutating it.
export function getEchoScoringReference(charId: string): EchoScoringReference | null {
  const profile = activeMainStatProfile(charId)
  if (!profile?.idealSubstatCounts || !profile.mainCountsByCost) {
    return null
  }

  return {
    idealSubstatCounts: { ...profile.idealSubstatCounts },
    idealSubstatValues: profile.idealSubstatValues
      ? { ...profile.idealSubstatValues }
      : Object.fromEntries(Object.entries(profile.idealSubstatCounts).map(([key, count]) => [
        key,
        (SUBSTAT_RANGES[key]?.max ?? 0) * count,
      ])),
    mainCountsByCost: Object.fromEntries(
      Object.entries(profile.mainCountsByCost).map(([cost, counts]) => [
        cost,
        { ...counts },
      ]),
    ),
    referenceEchoes: (profile.referenceEchoes ?? []).map((echo) => ({
      ...echo,
      mainStats: {
        primary: { ...echo.mainStats.primary },
        secondary: { ...echo.mainStats.secondary },
      },
      substats: { ...echo.substats },
    })),
  }
}

function notifyMainStatProfile(charId: string): void {
  mainStatProfileRevisionByChar.set(
    charId,
    (mainStatProfileRevisionByChar.get(charId) ?? 0) + 1,
  )

  for (const listener of mainStatProfileListenersByChar.get(charId) ?? []) {
    listener()
  }
}

export function getEchoScoringRevision(charId: string): number {
  return mainStatProfileRevisionByChar.get(charId) ?? 0
}

export function subscribeEchoScoring(
    charId: string,
    listener: () => void,
): () => void {
  let listeners = mainStatProfileListenersByChar.get(charId)
  if (!listeners) {
    listeners = new Set()
    mainStatProfileListenersByChar.set(charId, listeners)
  }

  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      mainStatProfileListenersByChar.delete(charId)
    }
  }
}

// resolve the generated fallback independently of any current simulation
// profile. the main-stat search uses this for utility stats that damage alone
// cannot value, and scoring uses it until the current context has been primed.
export function getGeneratedMainStatWeight(
    charId: string,
    key: string,
    cost: number,
): number {
  const weight = getWeight(charId, key)
  if (weight <= 0) {
    return 0
  }

  const cacheKey = `${getWeightSetKey()}:${charId}:${cost}`
  let ceiling = mainWeightCeilingCache.get(cacheKey)
  if (ceiling === undefined) {
    ceiling = Math.max(
      0,
      ...Object.keys(ECHO_MAIN_STATS[cost] ?? {}).map((mainKey) => getWeight(charId, mainKey)),
    )
    mainWeightCeilingCache.set(cacheKey, ceiling)
  }

  return ceiling > 0 ? weight / ceiling : 0
}

// a cache miss retains the current scoring profile until a replacement is
// prepared; it does not temporarily restore generated fallback weights.
export function activateEchoMainStatScoreProfile(
    charId: string,
    cacheKey: string,
): boolean {
  const profile = mainStatProfiles.get(cacheKey)
  if (!profile || profile.charId !== charId) {
    return false
  }

  // refresh insertion order so frequently revisited contexts stay in the lru.
  mainStatProfiles.delete(cacheKey)
  mainStatProfiles.set(cacheKey, profile)
  if (activeMainStatProfileByChar.get(charId) !== cacheKey) {
    activeMainStatProfileByChar.set(charId, cacheKey)
    notifyMainStatProfile(charId)
  }
  return true
}

// store and activate a completed context profile. the cache is intentionally
// small: each entry is cheap, while scenarios and target configurations can be
// edited indefinitely during a session.
export function cacheEchoMainStatScoreProfile(
    profile: EchoMainStatScoreProfile,
): void {
  mainStatProfiles.delete(profile.cacheKey)
  mainStatProfiles.set(profile.cacheKey, profile)
  activeMainStatProfileByChar.set(profile.charId, profile.cacheKey)
  notifyMainStatProfile(profile.charId)

  while (mainStatProfiles.size > MAIN_STAT_PROFILE_LIMIT) {
    const oldestKey = mainStatProfiles.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    mainStatProfiles.delete(oldestKey)

    for (const [charId, activeKey] of activeMainStatProfileByChar) {
      if (activeKey === oldestKey) {
        activeMainStatProfileByChar.delete(charId)
        notifyMainStatProfile(charId)
      }
    }
  }
}

export function deactivateEchoMainStatScoreProfile(charId: string): void {
  if (activeMainStatProfileByChar.delete(charId)) {
    notifyMainStatProfile(charId)
  }
}

// normalize primary-stat relevance within the main stats that can legally
// appear at this cost. this keeps the best 1/3/4-cost main worth the same 44
// points without flattening the generated damage weights used for substats.
function getMainWeight(charId: string, key: string, cost: number): number {
  const profile = activeMainStatProfile(charId)
  if (profile?.bestByCost[cost]?.includes(key)) {
    return 1
  }

  const contextualWeight = profile?.weightsByCost[cost]?.[key]

  if (contextualWeight !== undefined && Number.isFinite(contextualWeight)) {
    return Math.max(0, Math.min(1, contextualWeight))
  }

  return getGeneratedMainStatWeight(charId, key, cost)
}

// resolve the score multiplier for a stat key depending on whether it is a substat
function resScrVl(key: string, isSubStat: boolean, cost: number): number {
  // flat stats are intentionally discounted compared to their percent versions
  if (key in FLAT_TO_PERCENT) {
    const factor = key === 'hpFlat' ? 0.05 : 0.6
    return factor * getSbstScr(key)
  }

  return isSubStat ? getSbstScr(key) : getMnstScr(key, cost)
}

// generated weights preserve the relative value of maximum legal rolls, but
// their absolute ceiling can differ by character after flat-stat calibration.
// normalize that effective ceiling before combining substats with the fixed
// 44-point main-stat reference so echo percentages remain comparable.
function getSubstatScoreScale(charId: string): number {
  const cacheKey = `${getWeightSetKey()}:${charId}`
  const cached = substatScoreScaleCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }

  const referenceScore = SUBSTAT_RANGES.critDmg?.max ?? 0
  const maxContribution = Object.entries(getWeightObj(charId))
      .filter(([key]) => key in SUBSTAT_RANGES && !isUtilityStat(charId, key))
      .reduce((maximum, [key, weight]) => {
        const maxValue = SUBSTAT_RANGES[key]?.max ?? 0
        const contribution = resScrVl(key, true, 0) * maxValue * weight
        return Math.max(maximum, contribution)
      }, 0)
  const scale = referenceScore > 0 && maxContribution > 0
    ? referenceScore / maxContribution
    : 1

  substatScoreScaleCache.set(cacheKey, scale)
  return scale
}

// before a reference exists, a generated weight below this floor marks a stat
// the resonator barely uses (lucilla's resonance skill sits at 0.12).
const RELEVANT_WEIGHT_FLOOR = 0.2

// the stats that earn echo score for this resonator. with an active reference
// these are its selected substats and main stats, so a highlighted stat is one
// that earns points. utility stats the resonator wants stay relevant.
export function getRelevantStatKeys(charId: string): Set<string> {
  const weights = getWeightObj(charId)
  const keys = new Set(Object.entries(weights).flatMap(([key, weight]) => (
    weight > 0 && isUtilityStat(charId, key) ? [key] : []
  )))
  const profile = activeMainStatProfile(charId)
  if (profile?.idealSubstatCounts) {
    for (const [key, count] of Object.entries(profile.idealSubstatCounts)) {
      if (count > 0) keys.add(key)
    }
    for (const mains of Object.values(profile.bestByCost)) {
      for (const key of mains) keys.add(key)
    }
    return keys
  }

  for (const [key, weight] of Object.entries(weights)) {
    if (weight >= RELEVANT_WEIGHT_FLOOR) keys.add(key)
  }
  return keys
}

export interface EchoScrRslt {
  mainScore: number
  subScore: number
  totalScore: number
}

// score one echo against the selected character's weight table
export function getEchoScrs(charId: string, echo: EchoInstance | null): EchoScrRslt {
  if (!echo) {
    return { mainScore: 0, subScore: 0, totalScore: 0 }
  }

  const def = getEchoById(echo.id)
  const cost = def?.cost ?? 1
  const substatScoreScale = getSubstatScoreScale(charId)
  let mainScore = 0
  let subScore = 0

  // score the primary main stat only
  // the secondary stat is fixed by cost and is not treated as the build-defining roll
  const primaryKey = echo.mainStats.primary.key
  if (!primaryKey.endsWith('Flat') && !isUtilityStat(charId, primaryKey)) {
    const scoreValue = resScrVl(primaryKey, false, cost)
    const weight = getMainWeight(charId, primaryKey, cost)
    mainScore += scoreValue * echo.mainStats.primary.value * weight
  }

  // score each substat using its normalized value and character weight
  for (const [key, value] of Object.entries(echo.substats)) {
    if (Number.isNaN(value) || isUtilityStat(charId, key)) {
      continue
    }

    const scoreValue = resScrVl(key, true, cost)
    const weight = getWeight(charId, key)
    subScore += scoreValue * value * weight * substatScoreScale
  }

  // guard against accidental NaN propagation
  mainScore = Number.isNaN(mainScore) ? 0 : mainScore
  subScore = Number.isNaN(subScore) ? 0 : subScore

  return {
    mainScore,
    subScore,
    totalScore: mainScore + subScore,
  }
}

function utilitySubstatSlots(charId: string, echo: EchoInstance | null | undefined): number {
  if (!echo) {
    return 0
  }

  return Object.entries(echo.substats).filter(([key, value]) => (
    isUtilityStat(charId, key) && Number.isFinite(value) && value > 0
  )).length
}

// estimate one echo's matching maximum after removing utility stats from both
// sides of the ratio. for a utility-er kit, a five-sub echo with one er roll is
// graded against its best four scorable substats.
export function getMaxEchoSc(
    charId: string,
    echo?: EchoInstance | null,
): number {
  const substatSlots = Math.max(0, 5 - utilitySubstatSlots(charId, echo))
  const includeMainStat = !echo
    || !isUtilityStat(charId, echo.mainStats.primary.key)
  const cacheKey = [
    getWeightSetKey(),
    charId,
    substatSlots,
    includeMainStat ? 'main' : 'no-main',
  ].join(':')
  const cached = maxEchoScoreCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }

  const weights = getWeightObj(charId)
  const substatScoreScale = getSubstatScoreScale(charId)

  const scored = Object.entries(weights)
      // only substats that can actually roll on echoes matter here
      .filter(([key]) => key in SUBSTAT_RANGES && !isUtilityStat(charId, key))
      .map(([key, weight]) => {
        const rawScore = resScrVl(key, true, 0) * weight
        const specMax = SUBSTAT_RANGES[key]?.max ?? 0
        return {
          key,
          weight,
          maxValue: specMax,
          score: rawScore * specMax * substatScoreScale,
        }
      })
      .filter(({ score }) => Number.isFinite(score) && score > 0)
      .sort((a, b) => b.score - a.score)

  const selected = scored.slice(0, substatSlots)
  const substatScore = selected.reduce((sum, stat) => sum + stat.score, 0)
  const mainStatScore = includeMainStat ? 44 : 0

  const result = substatScore + mainStatScore
  maxEchoScoreCache.set(cacheKey, result)
  return result
}

// score one echo as a percent of the maximum possible score
export function getEchoScrPr(charId: string, echo: EchoInstance | null): number {
  if (!charId || !echo) {
    return 0
  }

  const maxScore = getMaxEchoSc(charId, echo)
  if (maxScore <= 0) {
    return 0
  }

  return (getEchoScrs(charId, echo).totalScore / maxScore) * 100
}

interface EchoLoadoutScoreResult {
  scores: Array<number | null>
  totalScore: number
  maxScore: number
}

const REFERENCE_MAIN_SCORE = 44
const referenceSubstatScore = () => SUBSTAT_RANGES.critDmg.max
const fullReferenceEchoScore = () => REFERENCE_MAIN_SCORE + (5 * referenceSubstatScore())

function scoreEchoLoadoutReference(
    charId: string,
    echoes: Array<EchoInstance | null>,
    profile: EchoMainStatScoreProfile,
): EchoLoadoutScoreResult | null {
  const idealSubstats = profile.idealSubstatCounts
  const mainTargets = profile.mainCountsByCost
  if (!idealSubstats || !mainTargets) {
    return null
  }

  const idealSlots = Object.values(idealSubstats).reduce((sum, count) => sum + count, 0)
  if (idealSlots !== 25 || Object.values(idealSubstats).some((count) => count < 0 || count > 5)) {
    return null
  }

  const earned = echoes.map(() => ({ main: 0, sub: 0 }))
  const fullMainIndices = new Set<number>()

  // main-stat counts belong to the whole reference build. when a build has
  // more copies than the legal target, deterministic uid ordering decides
  // which copy consumes the target, awarding that target once.
  for (const [costText, targetCounts] of Object.entries(mainTargets)) {
    const cost = Number(costText)
    for (const [key, count] of Object.entries(targetCounts)) {
      echoes
        .flatMap((echo, index) => (
          echo
          && getEchoById(echo.id)?.cost === cost
          && echo.mainStats.primary.key === key
            ? [{ index, uid: echo.uid }]
            : []
        ))
        .sort((left, right) => left.uid.localeCompare(right.uid) || left.index - right.index)
        .slice(0, Math.max(0, count))
        .forEach(({ index }) => fullMainIndices.add(index))
    }
  }

  for (let index = 0; index < echoes.length; index += 1) {
    const echo = echoes[index]
    if (!echo) continue
    const key = echo.mainStats.primary.key
    if (isUtilityStat(charId, key)) continue
    const cost = getEchoById(echo.id)?.cost ?? 1
    const targetCount = mainTargets[cost]?.[key] ?? 0
    const weight = fullMainIndices.has(index)
      ? 1
      : targetCount > 0
        ? 0
        : Math.max(0, Math.min(1, profile.weightsByCost[cost]?.[key]
          ?? getGeneratedMainStatWeight(charId, key, cost)))
    earned[index].main = REFERENCE_MAIN_SCORE * weight
  }

  // share each family's fixed point budget proportionally across its rolls.
  // total credit saturates at the useful value ceiling, with at most one full
  // roll's credit per echo. no piece loses hp credit just because another uid
  // won a tie, and extra over-cap value cannot increase the loadout score.
  for (const [key, count] of Object.entries(idealSubstats)) {
    const maxValue = SUBSTAT_RANGES[key]?.max ?? 0
    if (count <= 0 || maxValue <= 0 || isUtilityStat(charId, key)) continue

    const targetValue = Math.max(
      Number.EPSILON,
      Math.min(maxValue * count, profile.idealSubstatValues?.[key] ?? (maxValue * count)),
    )
    const candidates = echoes
      .flatMap((echo, index) => {
        const value = echo?.substats[key]
        if (!echo || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          return []
        }
        return [{ index, uid: echo.uid, value: Math.min(value, maxValue) }]
      })
      .sort((left, right) => (
        (right.value / maxValue) - (left.value / maxValue)
        || left.uid.localeCompare(right.uid)
        || left.index - right.index
      ))
    const totalValue = candidates.reduce((sum, candidate) => sum + candidate.value, 0)
    let remainingPoints = count * referenceSubstatScore()
      * Math.min(1, totalValue / targetValue)
    let active = candidates.map((candidate) => ({ ...candidate }))
    while (active.length > 0 && remainingPoints > 0) {
      const activeValue = active.reduce((sum, candidate) => sum + candidate.value, 0)
      if (activeValue <= 0) break
      const capped = active.filter((candidate) => (
        (remainingPoints * candidate.value) / activeValue >= referenceSubstatScore()
      ))
      if (capped.length === 0) {
        for (const candidate of active) {
          earned[candidate.index].sub += remainingPoints * candidate.value / activeValue
        }
        break
      }
      for (const candidate of capped) {
        earned[candidate.index].sub += referenceSubstatScore()
        remainingPoints -= referenceSubstatScore()
      }
      const cappedIndices = new Set(capped.map(({ index }) => index))
      active = active.filter(({ index }) => !cappedIndices.has(index))
    }
  }

  let totalScore = 0
  let maxScore = 0
  const scores = echoes.map((echo, index) => {
    if (!echo) {
      maxScore += fullReferenceEchoScore()
      return null
    }

    const includeMain = !isUtilityStat(charId, echo.mainStats.primary.key)
    const subSlots = Math.max(0, 5 - utilitySubstatSlots(charId, echo))
    const echoMax = (includeMain ? REFERENCE_MAIN_SCORE : 0)
      + (subSlots * referenceSubstatScore())
    const echoScore = Math.min(echoMax, earned[index].main + earned[index].sub)
    totalScore += echoScore
    maxScore += echoMax
    return echoMax > 0 ? (echoScore / echoMax) * 100 : 0
  })

  return { scores, totalScore, maxScore }
}

// score echoes as one loadout against the active fixed legal reference. the
// fallback exists only while no simulation profile has been prepared yet.
export function getEchoLoadoutScores(
    charId: string,
    echoes: Array<EchoInstance | null>,
): Array<number | null> {
  if (!charId) {
    return echoes.map(() => null)
  }

  const profile = activeMainStatProfile(charId)
  const reference = profile
    ? scoreEchoLoadoutReference(charId, echoes, profile)
    : null
  return reference?.scores
    ?? echoes.map((echo) => (echo ? getEchoScrPr(charId, echo) : null))
}

// score the full five-echo build as a percent of the theoretical maximum
export function getMkScrPrcn(charId: string, echoes: Array<EchoInstance | null>): number {
  if (!charId) {
    return 0
  }

  const loadout = echoes.slice(0, 5)
  while (loadout.length < 5) loadout.push(null)
  const profile = activeMainStatProfile(charId)
  const reference = profile
    ? scoreEchoLoadoutReference(charId, loadout, profile)
    : null
  if (reference) {
    return reference.maxScore > 0
      ? (reference.totalScore / reference.maxScore) * 100
      : 0
  }

  const fullEchoMax = getMaxEchoSc(charId)
  let maxMkScr = 0
  let totalScore = 0

  // preserve the five-echo build denominator for empty slots while allowing
  // each equipped echo to omit only the utility slots it actually contains.
  for (let index = 0; index < 5; index += 1) {
    const echo = loadout[index] ?? null
    maxMkScr += echo ? getMaxEchoSc(charId, echo) : fullEchoMax
    totalScore += getEchoScrs(charId, echo).totalScore
  }

  return maxMkScr > 0 ? (totalScore / maxMkScr) * 100 : 0
}
