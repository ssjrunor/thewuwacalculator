/*
  Author: Runor Ewhro
  description: calculates damage, healing and shields for individual skills and rotation entries.
*/

import type { EnemyProfile } from '@/domain/entities/appState'
import { isNoEnemy } from '@/domain/entities/appState'
import type {
  DamageResult,
  AttributeKey,
  FinalStats,
  ModBuff,
  NegEffectKey,
  OffTuneTrace,
  SkillDef,
  SkillTypeKey,
} from '@/domain/entities/stats'
import { getNegEffectDef, NEG_EFFECT_ELEM } from '@/engine/gameData/negativeEffects'
import { getNegBase } from '@/engine/formulas/negativeEffects'
import { getTuneLevel, tuneDamageFactor } from '@/engine/formulas/tuneRupture'
import {
  compileSkillRecord,
  FIELD_AMPLIFY,
  FIELD_CRIT_DMG,
  FIELD_CRIT_RATE,
  FIELD_DEF_IGNORE,
  FIELD_DEF_SHRED,
  FIELD_DMG_BONUS,
  FIELD_DMG_VULN,
  FIELD_RES_SHRED,
  FIELD_RES_IGNORE,
  type SkillRecord,
} from '@/engine/formulas/skillRecord.ts'
import {
  defenseReduction,
  enemyDefenseBase,
  getEnemyRes,
  resistMult,
  resolveDamageFactors,
  resolveHits,
} from '@/engine/formulas/damageFactors.ts'
import { syncNumericTeam, type NumericTeamState } from '@/engine/effects/numericTeam.ts'
import {
  NUMERIC_ATTRIBUTES,
  NUMERIC_FINAL_CELL_COUNT,
  NUMERIC_NEGATIVE_EFFECTS,
  NUMERIC_SKILL_TYPES,
  finalAttributeCell,
  finalCoreCell,
  finalNegativeCell,
  finalSkillTypeCell,
  finalTopCell,
  packFinalStats,
} from '@/engine/rotation/numericLayout.ts'

export interface DirectSkillCtx {
  baseAtk: number
  baseHp: number
  baseDef: number
  finalAtk: number
  finalHp: number
  finalDef: number
  finalER: number
  critRate: number
  critDmg: number
  dmgBonus: number
  amplify: number
  finalDmg: number
  finalDmg2: number
  resMult: number
  defMult: number
  dmgVulnMult: number
  dmgBonusMult: number
  ampMult: number
  finalDmgMult: number
  finalDmg2Mult: number
  scalingAtk: number
  scalingHp: number
  scalingDef: number
  scalingER: number
  multiplier: number
  hitScale: number
  hitCount: number
  flatDmg: number
  fixedDmg: number
}

export interface CalcSkillDamageOptions {
  includeSubHits?: boolean
}

// write normal, critical and average damage into caller-provided storage during compiled rotation execution
export interface SkillDamageScoreTarget {
  values: Float64Array
  offset?: number
}

interface HitSummary {
  hitScale: number
  hitCount: number
}

// map the shared damage factors to the fields used by skill results
function calcDamageCtx(
    finalStats: FinalStats,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
) {
  const factors = resolveDamageFactors(finalStats, skill, enemy, level)

  return {
    zeroed: factors.zeroed,
    skillTypeAll: factors.skillTypeAll,
    skillTypeBuff: factors.skillTypeBuff,
    attributeAll: factors.attributeAll,
    attributeElement: factors.attrElement,
    skillBuffs: factors.skillBuffs,
    resMult: factors.resMult,
    defenseMultiplier: factors.defMult,
    damageBonusMultiplier: factors.dmgBonusMult,
    amplifyMultiplier: factors.ampMult,
    dmgVulnMultiplier: factors.dmgVulnMult,
    finalDmgMultiplier: factors.finalDmgMult,
    finalDmg2Multiplier: factors.finalDmg2Mult,
    critRate: factors.critRate,
    critDmg: factors.critDmg,
  }
}

// include sub-hit rows unless the caller explicitly disables them
function shldInclSubHits(options?: CalcSkillDamageOptions): boolean {
  return options?.includeSubHits !== false
}

// weight each hit multiplier by its count when calculating the aggregate hit scale
function summarizeHits(hits: SkillDef['hits']): HitSummary {
  let hitScale = 0
  let hitCount = 0

  for (const hit of hits) {
    hitScale += hit.multiplier * hit.count
    hitCount += hit.count
  }

  return {
    hitScale,
    hitCount,
  }
}

function makeDirectSkill(
    finalStats: FinalStats,
    skill: SkillDef,
    shared: ReturnType<typeof calcDamageCtx>,
): DirectSkillCtx {
  const hits = resolveHits(skill, skill.multiplier)
  const hitSummary = summarizeHits(hits)

  return {
    baseAtk: finalStats.atk.base,
    baseHp: finalStats.hp.base,
    baseDef: finalStats.def.base,
    finalAtk: finalStats.atk.final,
    finalHp: finalStats.hp.final,
    finalDef: finalStats.def.final,
    finalER: finalStats.energyRegen,
    critRate: shared.critRate * 100,
    critDmg: shared.critDmg * 100,
    dmgBonus: (shared.damageBonusMultiplier - 1) * 100,
    amplify: (shared.amplifyMultiplier - 1) * 100,
    finalDmg: (shared.finalDmgMultiplier - 1) * 100,
    finalDmg2: (shared.finalDmg2Multiplier - 1) * 100,
    resMult: shared.resMult,
    defMult: shared.defenseMultiplier,
    dmgVulnMult: shared.dmgVulnMultiplier,
    dmgBonusMult: shared.damageBonusMultiplier,
    ampMult: shared.amplifyMultiplier,
    finalDmgMult: shared.finalDmgMultiplier,
    finalDmg2Mult: shared.finalDmg2Multiplier,
    scalingAtk: skill.scaling.atk,
    scalingHp: skill.scaling.hp,
    scalingDef: skill.scaling.def,
    scalingER: skill.scaling.energyRegen,
    multiplier: skill.multiplier,
    hitScale: hits.length > 0 ? hitSummary.hitScale : skill.multiplier,
    hitCount: hits.length > 0 ? hitSummary.hitCount : 1,
    flatDmg: finalStats.flatDmg + skill.flat,
    fixedDmg: skill.fixedDmg ?? 0,
  }
}

// expose a detailed direct-damage calculation context for debugging or inspection
export function makeSkillDamage(
    finalStats: FinalStats,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
): DirectSkillCtx {
  const shared = calcDamageCtx(finalStats, skill, enemy, level)
  return makeDirectSkill(finalStats, skill, shared)
}

export interface DamageCombatState {
  spectroFrazzle?: number
  spctFrzz?: number
  aeroErosion?: number
  fusionBurst?: number
  glacioChafe?: number
  electroFlare?: number
  electroRage?: number
}

export interface NumericDamageLane {
  finals: Float64Array
  offset: number
  immunityAll: number
  immunityElements: number
  immunitySkillTypes: number
  immunityNegative: number
  // track stat reads during search replay for cache validation
  reads?: Set<number>
}

export interface NumericEffectiveStats {
  atk: number | null
  hp: number | null
  def: number | null
  multiplier: number | null
  critRate: number | null
  critDmg: number | null
  bonus: number | null
  amplify: number | null
  energyRegen: number | null
  defIgnore: number | null
  defShred: number | null
  dmgVuln: number | null
  resistance: number | null
  offTune: string | null
  offTuneTrace?: OffTuneTrace | null
  tuneBreakBoost: number | null
  finalDmg: number | null
  finalDmg2: number | null
  flatDmg: number | null
}

const skillTypeIndex = new Map(NUMERIC_SKILL_TYPES.map((field, index) => [field, index]))

function objectDamageLane(finalStats: FinalStats): NumericDamageLane {
  let elements = 0
  let skillTypes = 0
  let negative = 0
  const immunities = finalStats.immunities
  for (const key of immunities?.elements ?? []) {
    const index = NUMERIC_ATTRIBUTES.indexOf(key)
    if (index > 0) elements |= 1 << (index - 1)
  }
  for (const key of immunities?.skillTypes ?? []) {
    const index = NUMERIC_SKILL_TYPES.indexOf(key)
    if (index >= 0) skillTypes |= 1 << index
  }
  for (const key of immunities?.negativeEffects ?? []) {
    const index = NUMERIC_NEGATIVE_EFFECTS.indexOf(key)
    if (index >= 0) negative |= 1 << index
  }
  return {
    finals: packFinalStats(finalStats),
    offset: 0,
    immunityAll: immunities?.all ? 1 : 0,
    immunityElements: elements,
    immunitySkillTypes: skillTypes,
    immunityNegative: negative,
  }
}

function teamDamageLane(
    state: NumericTeamState,
    lane: number,
    finals: Float64Array = state.finals,
): NumericDamageLane {
  // apply pending stat updates before reading derived values
  syncNumericTeam(state)
  return {
    finals,
    offset: finals === state.finals ? lane * NUMERIC_FINAL_CELL_COUNT : 0,
    immunityAll: state.immunityAll[lane] ?? 0,
    immunityElements: state.immunityElements[lane] ?? 0,
    immunitySkillTypes: state.immunitySkillTypes[lane] ?? 0,
    immunityNegative: state.immunityNegative[lane] ?? 0,
  }
}

function numericFinal(lane: NumericDamageLane, cell: number): number {
  lane.reads?.add(cell)
  return lane.finals[lane.offset + cell] ?? 0
}

interface MemoizedNumericDamage {
  skill: SkillDef
  enemy: string
  level: number
  multiplier: number
  immunities: number[]
  combat: Array<[string, unknown]>
  cells: Uint16Array
  values: Float64Array
  result: Float64Array
}

// reuse an event score only when its recorded inputs match, then execute rotation writes in order
export class NumericDamageMemo {
  private readonly events = new Map<string, MemoizedNumericDamage[]>()
  private readonly enemies = new WeakMap<EnemyProfile, string>()
  hits = 0
  misses = 0

  score(
    key: string,
    target: SkillDamageScoreTarget,
    state: NumericTeamState,
    laneIndex: number,
    finals: Float64Array,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combat: DamageCombatState,
    multiplier: number,
  ): void {
    const lane = teamDamageLane(state, laneIndex, finals)
    let enemyKey = this.enemies.get(enemy)
    if (enemyKey === undefined) {
      enemyKey = JSON.stringify(enemy)
      this.enemies.set(enemy, enemyKey)
    }
    const entries = this.events.get(key) ?? []
    const combatKeys = Object.keys(combat)
    for (const entry of entries) {
      if (entry.skill !== skill || entry.enemy !== enemyKey || entry.level !== level
        || !Object.is(entry.multiplier, multiplier)
        || entry.immunities[0] !== lane.immunityAll
        || entry.immunities[1] !== lane.immunityElements
        || entry.immunities[2] !== lane.immunitySkillTypes
        || entry.immunities[3] !== lane.immunityNegative
        || entry.combat.length !== combatKeys.length
        || entry.combat.some(([path, value]) => !Object.hasOwn(combat, path)
          || !Object.is((combat as Record<string, unknown>)[path], value))) continue
      let matches = true
      for (let index = 0; index < entry.cells.length; index += 1) {
        if (!Object.is(entry.values[index], lane.finals[lane.offset + entry.cells[index]!])) {
          matches = false
          break
        }
      }
      if (!matches) continue
      target.values.set(entry.result, target.offset ?? 0)
      this.hits += 1
      return
    }
    this.misses += 1
    lane.reads = new Set()
    runNumericDamageKernel(target, lane, skill, enemy, level, combat, multiplier)
    const cells = Uint16Array.from(lane.reads)
    // limit the cached variants for each rotation event
    if (entries.length >= 4) entries.shift()
    entries.push({
      skill, enemy: enemyKey, level, multiplier,
      immunities: [lane.immunityAll, lane.immunityElements, lane.immunitySkillTypes, lane.immunityNegative],
      combat: combatKeys.map((path) => [path, (combat as Record<string, unknown>)[path]]),
      cells, values: Float64Array.from(cells, (cell) => lane.finals[lane.offset + cell]!),
      result: target.values.slice(target.offset ?? 0, (target.offset ?? 0) + 3),
    })
    this.events.set(key, entries)
  }
}

function numericTop(lane: NumericDamageLane, stat: Parameters<typeof finalTopCell>[0]): number {
  return numericFinal(lane, finalTopCell(stat))
}

function numericAttribute(
    lane: NumericDamageLane,
    attribute: 'all' | AttributeKey,
    field: keyof ModBuff,
): number {
  return numericFinal(lane, finalAttributeCell(attribute, field))
}

function numericSkillType(
    lane: NumericDamageLane,
    skillType: SkillTypeKey,
    field: keyof ModBuff,
): number {
  return numericFinal(lane, finalSkillTypeCell(skillType, field))
}

function numericSkillTypes(
    lane: NumericDamageLane,
    skillTypes: readonly SkillTypeKey[],
    field: keyof ModBuff,
): number {
  let value = 0
  let seen = 0
  for (const skillType of skillTypes) {
    if (skillType === 'all') continue
    const index = skillTypeIndex.get(skillType) ?? 0
    const bit = 1 << index
    if (seen & bit) continue
    seen |= bit
    value += numericSkillType(lane, skillType, field)
  }
  return value
}

function numericLayer(
    lane: NumericDamageLane,
    skill: SkillDef,
    field: keyof ModBuff,
): number {
  return numericAttribute(lane, 'all', field)
    + numericAttribute(lane, skill.element, field)
    + numericSkillType(lane, 'all', field)
    + numericSkillTypes(lane, skill.skillType, field)
    + (skill.skillBuffs?.[field] ?? 0)
}

function numericBasePower(lane: NumericDamageLane, skill: SkillDef): number {
  return numericFinal(lane, finalCoreCell('atk', 'final')) * skill.scaling.atk
    + numericFinal(lane, finalCoreCell('hp', 'final')) * skill.scaling.hp
    + numericFinal(lane, finalCoreCell('def', 'final')) * skill.scaling.def
    + numericTop(lane, 'energyRegen') * skill.scaling.energyRegen
}

function numericImmune(lane: NumericDamageLane, skill: SkillDef): boolean {
  if (lane.immunityAll) return true
  const attribute = NUMERIC_ATTRIBUTES.indexOf(skill.element) - 1
  if (attribute >= 0 && (lane.immunityElements & (1 << attribute))) return true
  for (const type of skill.skillType) {
    const index = skillTypeIndex.get(type)
    if (index !== undefined && (lane.immunitySkillTypes & (1 << index))) return true
  }
  const negative = NUMERIC_NEGATIVE_EFFECTS.indexOf(skill.archetype as NegEffectKey)
  return negative >= 0 && Boolean(lane.immunityNegative & (1 << negative))
}

function numericSkillMultiplier(skill: SkillDef): number {
  if (skill.hits.length > 0) {
    let total = 0
    for (const hit of skill.hits) total += hit.multiplier * hit.count
    return total
  }
  return (skill.archetype === 'tuneRupture' || skill.archetype === 'hack')
    ? skill.tuneRuptureScale ?? 16
    : skill.multiplier
}

// read final stats directly from the rotation's numeric buffers
export function resolveNumericEffectiveStats(
    state: NumericTeamState,
    laneIndex: number,
    finals: Float64Array,
    skill: SkillDef,
    enemy: EnemyProfile,
): NumericEffectiveStats {
  const lane = teamDamageLane(state, laneIndex, finals)
  const skillBuff = (field: keyof ModBuff): number => skill.skillBuffs?.[field] ?? 0
  const type = (field: keyof ModBuff): number => numericSkillTypes(lane, skill.skillType, field)
  const allType = (field: keyof ModBuff): number => numericSkillType(lane, 'all', field)
  const attr = (field: keyof ModBuff): number =>
    numericAttribute(lane, 'all', field) + numericAttribute(lane, skill.element, field)
  const layered = (field: keyof ModBuff): number =>
    attr(field) + allType(field) + type(field) + skillBuff(field)
  const noEnemy = isNoEnemy(enemy)
  const resistance = noEnemy
    ? null
    : getEnemyRes(enemy, skill.element) - layered('resShred') - layered('resIgnore')
  const base: NumericEffectiveStats = {
    atk: numericFinal(lane, finalCoreCell('atk', 'final')),
    hp: numericFinal(lane, finalCoreCell('hp', 'final')),
    def: numericFinal(lane, finalCoreCell('def', 'final')),
    multiplier: numericSkillMultiplier(skill),
    critRate: numericTop(lane, 'critRate'),
    critDmg: numericTop(lane, 'critDmg'),
    bonus: numericTop(lane, 'dmgBonus'),
    amplify: numericTop(lane, 'amplify'),
    energyRegen: numericTop(lane, 'energyRegen'),
    defIgnore: numericTop(lane, 'defIgnore') + layered('defIgnore'),
    defShred: numericTop(lane, 'defShred') + layered('defShred'),
    dmgVuln: numericTop(lane, 'dmgVuln') + layered('dmgVuln'),
    resistance,
    offTune: null,
    tuneBreakBoost: numericTop(lane, 'tuneBreakBoost'),
    finalDmg2: numericTop(lane, 'finalDmg2'),
    finalDmg: numericTop(lane, 'finalDmg') + (skill.skillFinalDmg ?? 0),
    flatDmg: numericTop(lane, 'flatDmg') + skill.flat,
  }

  if (skill.archetype === 'healing') {
    return { ...base, bonus: numericTop(lane, 'healingBonus') + (skill.skillHealingBonus ?? 0) }
  }
  if (skill.archetype === 'shield') {
    return { ...base, bonus: numericTop(lane, 'shieldBonus') + (skill.skillShieldBonus ?? 0) }
  }
  if (skill.archetype === 'tuneConcord') {
    return {
      ...base, critRate: 0, critDmg: 100, bonus: 0, amplify: 0,
      defIgnore: 0, defShred: 0, flatDmg: 0,
      finalDmg: numericTop(lane, 'finalDmg'),
    }
  }
  if (skill.archetype === 'tuneRupture' || skill.archetype === 'hack') {
    return {
      ...base,
      critRate: skill.archetype === 'tuneRupture' ? (skill.tuneRuptureCritRate ?? 0) * 100 : 0,
      critDmg: skill.archetype === 'tuneRupture' ? (skill.tuneRuptureCritDmg ?? 1) * 100 : 100,
      bonus: numericSkillType(lane, skill.archetype, 'dmgBonus'),
      amplify: 0,
      defIgnore: numericTop(lane, 'defIgnore') + layered('defIgnore'),
    }
  }
  if (NUMERIC_NEGATIVE_EFFECTS.includes(skill.archetype as NegEffectKey)) {
    const archetype = skill.archetype as NegEffectKey
    return {
      ...base,
      critRate: ((skill.negativeEffectCritRate ?? 0) * 100)
        + numericFinal(lane, finalNegativeCell(archetype, 'critRate')),
      critDmg: ((skill.negativeEffectCritDmg ?? 1) * 100)
        + numericFinal(lane, finalNegativeCell(archetype, 'critDmg')),
      bonus: type('dmgBonus'),
      amplify: numericSkillType(lane, archetype, 'amplify') + skillBuff('amplify'),
      defIgnore: type('defIgnore') + skillBuff('defIgnore'),
      defShred: numericTop(lane, 'defShred') + attr('defShred') + type('defShred'),
      dmgVuln: numericTop(lane, 'dmgVuln') + attr('dmgVuln') + type('dmgVuln'),
      resistance: noEnemy
        ? null
        : getEnemyRes(enemy, skill.element) - attr('resShred') - type('resShred'),
    }
  }

  return {
    ...base,
    critRate: numericTop(lane, 'critRate') + layered('critRate'),
    critDmg: numericTop(lane, 'critDmg') + layered('critDmg'),
    bonus: numericTop(lane, 'dmgBonus') + layered('dmgBonus'),
    amplify: numericTop(lane, 'amplify') + layered('amplify'),
  }
}

function writeScore(target: SkillDamageScoreTarget, normal: number, crit: number, avg: number): void {
  const offset = target.offset ?? 0
  target.values[offset] = normal
  target.values[offset + 1] = crit
  target.values[offset + 2] = avg
}

// evaluate one lane of final stats and optionally record each hit alongside the totals
function runLoweredSkillDamage(
    target: SkillDamageScoreTarget,
    lane: NumericDamageLane,
    record: SkillRecord,
    enemy: EnemyProfile,
    level: number,
    multiplierScale: number,
): void {
  const finals = lane.finals
  const base = lane.offset

  if (lane.immunityAll
    || (lane.immunityElements & record.attributeBit)
    || (lane.immunitySkillTypes & record.skillTypeMask)
    || (lane.immunityNegative & record.negativeBit)) {
    writeScore(target, 0, 0, 0)
    return
  }

  const noEnemy = isNoEnemy(enemy)
  const baseRes = noEnemy ? 0 : enemy.res[record.enemyResKey]
  if (baseRes === 100) {
    writeScore(target, 0, 0, 0)
    return
  }

  const cells = record.fieldCells
  const starts = record.fieldStart
  const field = (index: number): number => {
    let sum = 0
    const end = starts[index + 1]!
    for (let cursor = starts[index]!; cursor < end; cursor += 1) {
      sum += finals[base + cells[cursor]!] ?? 0
    }
    sum += record.fieldConst[index]!
    const topCell = record.fieldTopCell[index]!
    return topCell >= 0 ? (finals[base + topCell] ?? 0) + sum : sum
  }

  const defIgnore = field(FIELD_DEF_IGNORE)
  const defShred = field(FIELD_DEF_SHRED)
  const enemyDefense = noEnemy
    ? 0
    : enemyDefenseBase(enemy) * defenseReduction(defIgnore, defShred)
  const defenseMult = noEnemy
    ? 1
    : (800 + 8 * level) / (800 + 8 * level + Math.max(0, enemyDefense))

  const totalMultiplier =
    (noEnemy ? 1 : resistMult(baseRes - field(FIELD_RES_SHRED) - field(FIELD_RES_IGNORE))) *
    defenseMult *
    (1 + field(FIELD_DMG_VULN) / 100) *
    (1 + field(FIELD_DMG_BONUS) / 100) *
    (1 + field(FIELD_AMPLIFY) / 100) *
    (1 + ((finals[base + record.finalDmgCell] ?? 0) + record.skillFinalDmg) / 100) *
    (1 + (finals[base + record.finalDmg2Cell] ?? 0) / 100)

  const critRate = field(FIELD_CRIT_RATE) / 100
  const critDmg = field(FIELD_CRIT_DMG) / 100
  const basePower =
    (finals[base + record.coreAtkCell] ?? 0) * record.scalingAtk
    + (finals[base + record.coreHpCell] ?? 0) * record.scalingHp
    + (finals[base + record.coreDefCell] ?? 0) * record.scalingDef
    + (finals[base + record.energyRegenCell] ?? 0) * record.scalingEnergyRegen
  const flat = (finals[base + record.flatDmgCell] ?? 0) + record.flat

  let normalTotal = 0
  let critTotal = 0
  let avgTotal = 0
  const hits = record.hits
  for (let index = 0; index < hits.length; index += 2) {
    const normal = (basePower * hits[index]! * multiplierScale + flat) * totalMultiplier
    const crit = normal * critDmg
    const avg = critRate >= 1 ? crit : crit * critRate + normal * (1 - critRate)
    const count = hits[index + 1]!
    normalTotal += normal * count
    critTotal += crit * count
    avgTotal += avg * count
  }
  writeScore(target, normalTotal, critTotal, avgTotal)
}

// evaluate direct, healing, shield, level-scaled, and negative-effect formulas against the same numeric stat lane
function runNumericDamageKernel(
    target: SkillDamageScoreTarget,
    lane: NumericDamageLane,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState: DamageCombatState | undefined,
    multiplierScale: number,
    subHits?: DamageResult['subHits'],
): void {
  // use the precomputed cell indices for direct damage when the caller requests totals only
  if (!subHits) {
    const record = compileSkillRecord(skill)
    if (record.lowered) {
      if (lane.reads) {
        for (const cell of record.fieldCells) lane.reads.add(cell)
        for (const cell of record.fieldTopCell) if (cell >= 0) lane.reads.add(cell)
        for (const cell of [record.finalDmgCell, record.finalDmg2Cell, record.coreAtkCell, record.coreHpCell,
          record.coreDefCell, record.energyRegenCell, record.flatDmgCell]) lane.reads.add(cell)
      }
      runLoweredSkillDamage(target, lane, record, enemy, level, multiplierScale)
      return
    }
  }

  let normalTotal = 0
  let critTotal = 0
  let avgTotal = 0
  const emit = (hit: SkillDef['hits'][number], normal: number, crit: number, avg: number) => {
    normalTotal += normal * hit.count
    critTotal += crit * hit.count
    avgTotal += avg * hit.count
    subHits?.push({ ...hit, normal, crit, avg })
  }
  const zero = () => {
    if (subHits) {
      for (const hit of skill.hits) subHits.push({ ...hit, normal: 0, crit: 0, avg: 0 })
    }
    writeScore(target, 0, 0, 0)
  }

  if (skill.archetype !== 'healing' && skill.archetype !== 'shield' && numericImmune(lane, skill)) {
    zero()
    return
  }

  if (skill.archetype === 'healing' || skill.archetype === 'shield') {
    const bonus = skill.archetype === 'healing'
      ? numericTop(lane, 'healingBonus') + (skill.skillHealingBonus ?? 0)
      : numericTop(lane, 'shieldBonus') + (skill.skillShieldBonus ?? 0)
    const value = Math.max(
      1,
      (numericBasePower(lane, skill) * skill.multiplier * multiplierScale + skill.flat) *
        (1 + bonus / 100),
    )
    writeScore(target, 0, 0, value)
    return
  }

  if (skill.archetype === 'skillDamage') {
    if ((skill.fixedDmg ?? 0) > 0) {
      const value = Math.max(1, skill.fixedDmg ?? 0) * multiplierScale
      const hits = resolveHits(skill, 1)
      let totalScale = 0
      for (const hit of hits) totalScale += hit.multiplier * multiplierScale * hit.count
      for (const hit of hits) {
        const scaled = hit.multiplier * multiplierScale
        const normal = totalScale > 0 ? value * scaled / totalScale : value
        emit(hit, normal, normal, normal)
      }
      writeScore(target, normalTotal, critTotal, avgTotal)
      return
    }

    const noEnemy = isNoEnemy(enemy)
    const baseRes = noEnemy ? 0 : getEnemyRes(enemy, skill.element)
    if (baseRes === 100) {
      zero()
      return
    }
    const defIgnore = numericTop(lane, 'defIgnore') + numericLayer(lane, skill, 'defIgnore')
    const defShred = numericTop(lane, 'defShred') + numericLayer(lane, skill, 'defShred')
    const enemyDefense = noEnemy
      ? 0
      : enemyDefenseBase(enemy) * defenseReduction(defIgnore, defShred)
    const defenseMult = noEnemy
      ? 1
      : (800 + 8 * level) / (800 + 8 * level + Math.max(0, enemyDefense))
    const totalMultiplier =
      (noEnemy ? 1 : resistMult(baseRes - numericLayer(lane, skill, 'resShred') - numericLayer(lane, skill, 'resIgnore'))) *
      defenseMult *
      (1 + (numericTop(lane, 'dmgVuln') + numericLayer(lane, skill, 'dmgVuln')) / 100) *
      (1 + (numericTop(lane, 'dmgBonus') + numericLayer(lane, skill, 'dmgBonus')) / 100) *
      (1 + (numericTop(lane, 'amplify') + numericLayer(lane, skill, 'amplify')) / 100) *
      (1 + numericTop(lane, 'finalDmg2') / 100) *
      (1 + (numericTop(lane, 'finalDmg') + (skill.skillFinalDmg ?? 0)) / 100)
    const critRate = (numericTop(lane, 'critRate') + numericLayer(lane, skill, 'critRate')) / 100
    const critDmg = (numericTop(lane, 'critDmg') + numericLayer(lane, skill, 'critDmg')) / 100
    const basePower = numericBasePower(lane, skill)
    const flat = numericTop(lane, 'flatDmg') + skill.flat
    for (const hit of skill.hits) {
      const normal = (basePower * hit.multiplier * multiplierScale + flat) * totalMultiplier
      const crit = normal * critDmg
      const avg = critRate >= 1 ? crit : crit * critRate + normal * (1 - critRate)
      emit(hit, normal, crit, avg)
    }
    writeScore(target, normalTotal, critTotal, avgTotal)
    return
  }

  if (skill.archetype === 'tuneRupture' || skill.archetype === 'hack' || skill.archetype === 'tuneConcord') {
    const kind = skill.archetype
    const baseRes = getEnemyRes(enemy, skill.element)
    if (baseRes === 100) {
      zero()
      return
    }
    const resistance = resistMult(baseRes - numericLayer(lane, skill, 'resShred') - numericLayer(lane, skill, 'resIgnore'))
    let defenseMult = 1
    if (kind !== 'tuneConcord') {
      const defIgnore = numericTop(lane, 'defIgnore') + numericLayer(lane, skill, 'defIgnore')
      const defShred = numericTop(lane, 'defShred') + numericLayer(lane, skill, 'defShred')
      const enemyDefense = enemyDefenseBase(enemy) * defenseReduction(defIgnore, defShred)
      defenseMult = (800 + 8 * level) /
        (800 + 8 * level + Math.max(0, enemyDefense))
    }
    const perHit =
      resistance * defenseMult *
      (1 + (numericTop(lane, 'dmgVuln') + numericLayer(lane, skill, 'dmgVuln')) / 100) *
      tuneDamageFactor(enemy.class, skill.ignoresOffTune) *
      (kind === 'tuneConcord' ? 1 : 1 + numericSkillType(lane, kind, 'dmgBonus') / 100) *
      (1 + numericTop(lane, 'tuneBreakBoost') / 100) *
      (1 + numericTop(lane, 'finalDmg') / 100) * (1 + numericTop(lane, 'finalDmg2') / 100)
    const critDmg = kind === 'tuneRupture' ? (skill.tuneRuptureCritDmg ?? 1) : 1
    const critRate = kind === 'tuneRupture' ? (skill.tuneRuptureCritRate ?? 0) : 0
    const levelScale = getTuneLevel(level)
    const fallback = kind === 'tuneConcord' ? skill.multiplier : skill.tuneRuptureScale ?? 16
    for (const hit of resolveHits(skill, fallback)) {
      const normal = hit.multiplier * multiplierScale * levelScale * perHit
      const crit = normal * critDmg
      const avg = critRate >= 1 ? crit : crit * critRate + normal * (1 - critRate)
      emit(hit, normal, crit, avg)
    }
    writeScore(target, normalTotal, critTotal, avgTotal)
    return
  }

  const archetype = skill.archetype as Extract<
    NegEffectKey,
    'spectroFrazzle' | 'aeroErosion' | 'fusionBurst' | 'glacioChafe' | 'electroFlare'
  >
  const stacks = combatState?.[archetype]
    ?? (archetype === 'spectroFrazzle' ? combatState?.spctFrzz : 0)
    ?? 0
  const stackCount = skill.stackMode === 'fixedMax'
    ? skill.stackMax ?? getNegEffectDef(archetype)
    : stacks
  const additional = archetype === 'electroFlare'
    ? (combatState?.electroRage ?? 0)
    : 0
  if (stackCount <= 0 && additional <= 0) {
    zero()
    return
  }
  const element = NEG_EFFECT_ELEM[archetype]
  const noEnemy = isNoEnemy(enemy)
  const baseRes = noEnemy ? 0 : getEnemyRes(enemy, element)
  if (baseRes === 100) {
    zero()
    return
  }
  const typeResShred = numericSkillTypes(lane, skill.skillType, 'resShred')
  const typeDefIgnore = numericSkillTypes(lane, skill.skillType, 'defIgnore')
  const typeDefShred = numericSkillTypes(lane, skill.skillType, 'defShred')
  const typeDmgVuln = numericSkillTypes(lane, skill.skillType, 'dmgVuln')
  const defShred = numericTop(lane, 'defShred')
    + numericAttribute(lane, 'all', 'defShred')
    + numericAttribute(lane, element, 'defShred')
    + typeDefShred
  const enemyDefense = noEnemy
    ? 0
    : enemyDefenseBase(enemy) * defenseReduction(
      typeDefIgnore + (skill.skillBuffs?.defIgnore ?? 0),
      defShred,
    )
  const defenseMult = noEnemy
    ? 1
    : (800 + 8 * level) / (800 + 8 * level + Math.max(0, enemyDefense))
  const perStack = getNegBase(archetype, level, stackCount, { fixedMv: skill.fixedMv })
    + (archetype === 'electroFlare'
      ? getNegBase(archetype, level, additional, { fixedMv: skill.fixedMv })
      : 0)
  const multiplier =
    perStack *
    (1 + (numericSkillType(lane, archetype, 'amplify')
      + (skill.skillBuffs?.amplify ?? 0)) / 100) *
    (1 + numericSkillTypes(lane, skill.skillType, 'dmgBonus') / 100) *
    (1 + numericTop(lane, 'finalDmg') / 100) * (1 + numericTop(lane, 'finalDmg2') / 100) *
    (noEnemy
      ? 1
      : resistMult(
        baseRes
        - numericAttribute(lane, 'all', 'resShred')
        - numericAttribute(lane, element, 'resShred')
        - typeResShred,
      )) *
    defenseMult *
    (1 + numericFinal(lane, finalNegativeCell(archetype, 'multiplier'))) *
    (1 + (
      numericTop(lane, 'dmgVuln')
      + numericAttribute(lane, 'all', 'dmgVuln')
      + numericAttribute(lane, element, 'dmgVuln')
      + typeDmgVuln
    ) / 100)
  const critRate = (skill.negativeEffectCritRate ?? 0)
    + numericFinal(lane, finalNegativeCell(archetype, 'critRate')) / 100
  const critDmg = (skill.negativeEffectCritDmg ?? 1)
    + numericFinal(lane, finalNegativeCell(archetype, 'critDmg')) / 100
  for (const hit of resolveHits(skill, 1)) {
    const normal = hit.multiplier * multiplierScale * multiplier
    const crit = normal * critDmg
    const avg = critRate >= 1 ? crit : crit * critRate + normal * (1 - critRate)
    emit(hit, normal, crit, avg)
  }
  writeScore(target, normalTotal, critTotal, avgTotal)
}

// pack the supplied stats once for the numeric damage calculation
export function calcSkillDamageScoreInto(
    target: SkillDamageScoreTarget,
    finalStats: FinalStats,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    multiplierScale = 1,
): void {
  runNumericDamageKernel(
    target,
    objectDamageLane(finalStats),
    skill,
    enemy,
    level,
    combatState,
    multiplierScale,
  )
}

// write scores into the supplied result for a prepared team
export function calcPackedSkillDamageScoreInto(
    target: SkillDamageScoreTarget,
    state: NumericTeamState,
    lane: number,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    multiplierScale = 1,
): void {
  runNumericDamageKernel(
    target,
    teamDamageLane(state, lane),
    skill,
    enemy,
    level,
    combatState,
    multiplierScale,
  )
}

// score the supplied final stats with the team's active immunities
export function calcNumericPlaneSkillDamageScoreInto(
    target: SkillDamageScoreTarget,
    state: NumericTeamState,
    lane: number,
    finals: Float64Array,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    multiplierScale = 1,
): void {
  runNumericDamageKernel(
    target,
    teamDamageLane(state, lane, finals),
    skill,
    enemy,
    level,
    combatState,
    multiplierScale,
  )
}

// record individual hits during the same calculation as the totals
export function calcNumericSkillDamage(
    state: NumericTeamState,
    lane: number,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    options?: CalcSkillDamageOptions,
): DamageResult {
  const values = new Float64Array(3)
  const subHits: DamageResult['subHits'] = []
  runNumericDamageKernel(
    { values },
    teamDamageLane(state, lane),
    skill,
    enemy,
    level,
    combatState,
    1,
    shldInclSubHits(options) ? subHits : undefined,
  )
  return { normal: values[0]!, crit: values[1]!, avg: values[2]!, subHits }
}

// capture damage details from a supplied final plane
export function calcNumericPlaneSkillDamage(
    state: NumericTeamState,
    lane: number,
    finals: Float64Array,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    options?: CalcSkillDamageOptions,
): DamageResult {
  const values = new Float64Array(3)
  const subHits: DamageResult['subHits'] = []
  runNumericDamageKernel(
    { values },
    teamDamageLane(state, lane, finals),
    skill,
    enemy,
    level,
    combatState,
    1,
    shldInclSubHits(options) ? subHits : undefined,
  )
  return { normal: values[0]!, crit: values[1]!, avg: values[2]!, subHits }
}

// pack the caller's stats for the shared damage calculation
export function calcSkillDamage(
    finalStats: FinalStats,
    skill: SkillDef,
    enemy: EnemyProfile,
    level: number,
    combatState?: DamageCombatState,
    options?: CalcSkillDamageOptions,
): DamageResult {
  const values = new Float64Array(3)
  const subHits: DamageResult['subHits'] = []
  runNumericDamageKernel(
    { values },
    objectDamageLane(finalStats),
    skill,
    enemy,
    level,
    combatState,
    1,
    shldInclSubHits(options) ? subHits : undefined,
  )
  return { normal: values[0]!, crit: values[1]!, avg: values[2]!, subHits }
}
