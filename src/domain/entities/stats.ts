/*
  Author: Runor Ewhro
  description: defines combat stats, skill scaling, damage entries and Off-Tune contributions.
*/

import type { CondExpr } from '@/domain/gameData/contracts'

export type AttributeKey =
    | 'aero'
    | 'glacio'
    | 'spectro'
    | 'fusion'
    | 'electro'
    | 'havoc'
    | 'physical'

export type SkillTypeKey =
    | 'all'
    | 'basicAtk'
    | 'heavyAtk'
    | 'resonanceSkill'
    | 'resonanceLiberation'
    | 'introSkill'
    | 'outroSkill'
    | 'echoSkill'
    | 'coord'
    | 'spectroFrazzle'
    | 'aeroErosion'
    | 'fusionBurst'
    | 'havocBane'
    | 'glacioChafe'
    | 'electroFlare'
    | 'healing'
    | 'shield'
    | 'tuneRupture'
    | 'tuneConcord'
    | 'hack'

export type SkillArch =
    | 'skillDamage'
    | 'tuneRupture'
    | 'tuneConcord'
    | 'hack'
    | 'spectroFrazzle'
    | 'aeroErosion'
    | 'fusionBurst'
    | 'glacioChafe'
    | 'electroFlare'
    | 'healing'
    | 'shield'

export type SkillAggType = 'damage' | 'healing' | 'shield'

export interface BaseStatBuff {
  percent: number
  flat: number
}

export interface ModBuff {
  resShred: number
  resIgnore: number
  dmgBonus: number
  amplify: number
  defIgnore: number
  defShred: number
  dmgVuln: number
  critRate: number
  critDmg: number
}

export type NegEffectKey =
    | 'spectroFrazzle'
    | 'aeroErosion'
    | 'fusionBurst'
    | 'havocBane'
    | 'glacioChafe'
    | 'electroFlare'

export interface NegEffectBuff {
  critRate: number
  critDmg: number
  multiplier: number
}

// damage is zero when the skill matches any immunity by element, skill type or negative effect, or when all damage is
// blocked
export interface ImmunitySet {
  all: boolean
  elements: AttributeKey[]
  skillTypes: SkillTypeKey[]
  negativeEffects: NegEffectKey[]
}

export type AttrBuffs = Record<'all' | AttributeKey, ModBuff>
export type SkillTypeBuffs = Record<SkillTypeKey, ModBuff>
export type NegEffectBuffs = Record<NegEffectKey, NegEffectBuff>

export interface UnifiedBuffPool {
  atk: BaseStatBuff
  hp: BaseStatBuff
  def: BaseStatBuff
  fixedStats: Partial<Record<'atk' | 'hp' | 'def', number>>
  attribute: AttrBuffs
  skillType: SkillTypeBuffs
  negativeEffect: NegEffectBuffs
  flatDmg: number
  amplify: number
  critRate: number
  critDmg: number
  energyRegen: number
  healingBonus: number
  shieldBonus: number
  dmgBonus: number
  defIgnore: number
  defShred: number
  dmgVuln: number
  /** additive bonus to the base Off-Tune Buildup Rate of 1 */
  offTuneBuildupRate: number
  tuneBreakBoost: number
  finalDmg: number
  immunities: ImmunitySet
}

export interface ResBaseStats {
  hp: number
  atk: number
  def: number
  critRate: number
  critDmg: number
  energyRegen: number
  healingBonus: number
  tuneBreakBoost: number
}

export interface FinalStats {
  atk: { base: number; final: number }
  hp: { base: number; final: number }
  def: { base: number; final: number }
  attribute: AttrBuffs
  skillType: SkillTypeBuffs
  negativeEffect: NegEffectBuffs
  flatDmg: number
  amplify: number
  critRate: number
  critDmg: number
  energyRegen: number
  healingBonus: number
  shieldBonus: number
  dmgBonus: number
  defIgnore: number
  defShred: number
  dmgVuln: number
  /** final Off-Tune Buildup Rate, where 1 represents 100% */
  offTuneBuildupRate: number
  tbb: number
  finalDmg: number
  immunities?: ImmunitySet
}

export interface ScalingStats {
  atk: number
  hp: number
  def: number
  energyRegen: number
}

export type SkillLevelSrc =
    | 'normalAttack'
    | 'resonanceSkill'
    | 'forteCircuit'
    | 'resonanceLiberation'
    | 'introSkill'
    | 'tuneBreak'

export interface SkillHitTable {
  label?: string
  count: number
  values: number[]
}

/**
 * one concrete DamageList packet with its own coefficient and combat metadata.
 */
export interface SkillDamageEntry {
  id: string
  resonatorId: string
  rawSkillId: string
  skillId: string | null
  hitKey: string
  hitIndex: number | null
  label: string
  count: number
  multiplier: number
  values: number[]
  skillType: SkillTypeKey[]
  element: AttributeKey
  scaling: ScalingStats
  damageType: string
  rawType: string
  propertyName: string
  rawCondition?: string
  energy?: number
  energyValues?: number[]
  elementPower?: number
  elementPowerValues?: number[]
  hardness?: number
  hardnessValues?: number[]
  toughness?: number
  toughnessValues?: number[]
  weakness?: number
  weaknessValues?: number[]
  replacesEntryId?: string
  variantWhen?: CondExpr
  provenance: 'matched' | 'authored' | 'unlinked'
}

/** Off-Tune contribution per hit before the buildup rate applies */
export interface OffTuneHit {
  label: string
  count: number
  /** the hit's off-tune for a single landing */
  weakness: number
  /** weakness x count */
  total: number
}

/** named Off-Tune contribution applied before or after the buildup rate */
export interface OffTuneSource {
  label: string
  value: number
}

/** unrounded hit and buff contributions to the gauge change for one rotation entry */
export interface OffTuneTrace {
  /** the gauge before this entry */
  before: number
  /** the gauge after it */
  after: number
  /** maximum Off-Tune Level for this enemy */
  max: number
  /** whether Tune Break emptied the gauge */
  reset: boolean
  /** whether the interval after Tune Break blocked this gain */
  sealed: boolean
  /** whether this entry follows a Tune Break */
  afterBreak: boolean
  /** first entry that can accumulate Off-Tune after a break */
  resume: 'mark' | 'default' | null
  /** the first entry to fill the gauge since the last reset */
  crest: boolean
  /** the gauge was already full when this entry landed */
  held: boolean
  hits: OffTuneHit[]
  hitTotal: number
  /** additions multiplied by the same buildup rate as the hits */
  pre: OffTuneSource[]
  preTotal: number
  /** buildup rate applied to hits and pre-rate additions */
  rate: number
  /** individual contributions to the buildup rate, expressed as fractions */
  rateSources: OffTuneSource[]
  /** (hitTotal + preTotal) x rate */
  rated: number
  /** fixed additions applied after the buildup rate */
  post: OffTuneSource[]
  postTotal: number
  /** repeat count applied to the total gain */
  repeats: number
  /** resulting gauge increase for this entry */
  gain: number
}

export interface SkillSubHit {
  label?: string
  count: number
  multiplier: number
  normal: number
  crit: number
  avg: number
}

export type TuneShifting = 'rupture' | 'strain' | 'hack' | 'concord'

export interface SkillDef {
  id: string
  label: string
  tab: string
  sectionTitle?: string
  // ordered skill types with the display type at index 0
  skillType: SkillTypeKey[]
  archetype: SkillArch
  aggregationType: SkillAggType
  element: AttributeKey
  multiplier: number
  multiplierValues?: number[]
  flat: number
  flatValues?: number[]
  fixedDmg?: number
  fixedDmgValues?: number[]
  /** Off-Tune gain multiplied by the buildup rate */
  offTune?: number
  /** fixed Off-Tune gain applied after the buildup rate */
  directOffTune?: number
  scaling: ScalingStats
  skillBuffs?: Partial<ModBuff>
  skillFinalDmg?: number
  skillHealingBonus?: number
  skillShieldBonus?: number
  // fallback multiplier for Tune Rupture and Hack skills without explicit hits
  tuneRuptureScale?: number
  // use a multiplier of 1 for enemy Off-Tune without changing the damage type or its other modifiers
  ignoresOffTune?: boolean
  tuneRuptureCritRate?: number
  tuneRuptureCritDmg?: number
  negativeEffectCritRate?: number
  negativeEffectCritDmg?: number
  stackMode?: 'fixedMax'
  stackMax?: number
  levelSource?: SkillLevelSrc | null
  visible?: boolean
  visibleWhen?: CondExpr
  /** team event that adds this response as an attached rotation feature. */
  triggeredBy?: 'teamTuneBreak'
  /** Shifting applications in priority order, with indices into the skill’s hit list */
  tuneShifting?: Array<{ kind: TuneShifting; when?: CondExpr; hitIndices?: number[] }>
  skillTypeWhen?: Array<{
    when: CondExpr
    skillType: SkillTypeKey[]
  }>
  skillVariantWhen?: Array<{
    when: CondExpr
    patch: SkillVariantPatch
  }>
  hits: Array<{
    label?: string
    count: number
    multiplier: number
  }>
  hitTable?: SkillHitTable[]
  damageEntries?: SkillDamageEntry[]
  fixedMv?: number
}

export type SkillVariantPatch = Partial<Omit<SkillDef, 'id' | 'skillVariantWhen'>>

export interface SkillCalcResult {
  normal: number
  crit: number
  avg: number
  subHits: SkillSubHit[]
}

export type DamageResult = SkillCalcResult
