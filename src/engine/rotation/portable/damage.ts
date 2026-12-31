/*
  Author: Runor Ewhro
  description: compiles skill effects and damage formulas into scalar instructions for rotation scoring.
*/

import { isNoEnemy } from '@/domain/entities/appState'
import type { SkillDef, ModBuff, NegEffectKey } from '@/domain/entities/stats'
import type { EffectOp, FeatDef, SkllMtchRule } from '@/domain/gameData/contracts'
import { enemyDefenseBase, getEnemyRes } from '@/engine/formulas/damageFactors'
import { getNegBase, type NegFfctArch } from '@/engine/formulas/negativeEffects'
import { getTuneLevel, tuneDamageFactor } from '@/engine/formulas/tuneRupture'
import { getNegEffectDef, NEG_EFFECT_ELEM } from '@/engine/gameData/negativeEffects'
import { finalCoreCell, finalTopCell, finalAttributeCell, finalSkillTypeCell, finalNegativeCell } from '../numericLayout'
import { ScalarOp, type Scalar } from './ir'
import { PortableTeam } from './team'

export interface PortableSkill {
  definition: SkillDef
  hits: Array<{ count: number; multiplier: Scalar }>
  multiplier: Scalar
  flat: Scalar
  buffs: Partial<Record<keyof ModBuff, Scalar>>
  scalars: Record<string, Scalar>
}
function isSkillOperation(operation: EffectOp): boolean {
  return operation.type === 'add_skill_mod' || operation.type === 'add_skill_scalar' || operation.type === 'add_skill_multiplier' || operation.type === 'add_skill_hit_multiplier' || operation.type === 'scale_skill_multiplier'
}
// whether a skill meets every filter the rule lists
export function matchesSkill(skill: SkillDef, match: SkllMtchRule | undefined): boolean {
  if (!match) return true
  return (!match.skillIds?.length || match.skillIds.includes(skill.id))
    && (!match.tabs?.length || match.tabs.includes(skill.tab))
    && (!match.skillTypes?.length || match.skillTypes.some((type) => skill.skillType.includes(type)))
    && (!match.elements?.length || match.elements.includes(skill.element))
    && (!match.labelIncludes?.length || match.labelIncludes.some((text) => skill.label.includes(text)))
}

// resolve skill variants, scaling, hit data, and scoped modifiers into scalar expressions for portable execution
export function lowerSkill(team: PortableTeam, lane: number, definition: SkillDef, feature: FeatDef): PortableSkill {
  team.sync()
  const { ir } = team
  const skill: PortableSkill = {
    definition, hits: definition.hits.map((hit) => ({ count: hit.count, multiplier: ir.constant(hit.multiplier) })),
    multiplier: ir.constant(definition.multiplier), flat: ir.constant(definition.flat),
    buffs: Object.fromEntries(Object.entries(definition.skillBuffs ?? {}).map(([key, value]) => [key, ir.constant(value!)])),
    scalars: Object.fromEntries(['fixedDmg', 'offTune', 'directOffTune', 'skillFinalDmg', 'skillHealingBonus', 'skillShieldBonus', 'tuneRuptureCritRate', 'tuneRuptureCritDmg', 'negativeEffectCritRate', 'negativeEffectCritDmg', 'fixedMv'].map((key) => [key, ir.constant((definition as unknown as Record<string, number>)[key] ?? 0)])),
  }
  const scalarWrites = new Map<string, Scalar>()
  const sumHits = () => ir.sum(skill.hits.map((hit) => ir.mul(hit.multiplier, ir.constant(hit.count))))
  for (const row of team.sources) for (const effect of row.effects) {
    if (effect.trigger !== 'skill' && !effect.operations.some(isSkillOperation)) continue
    const gate = team.effectGate(row, effect, lane)
    if (ir.value(gate) === 0) continue
    for (const operation of effect.operations) {
      if (!isSkillOperation(operation) || !('value' in operation) || !matchesSkill(definition, 'match' in operation ? operation.match : undefined)) continue
      const value = team.effectAmount(row, effect, lane, operation)
      // an inactive effect selects the unmodified value
      if (operation.type === 'add_skill_mod') skill.buffs[operation.mod] = ir.select(gate, ir.add(skill.buffs[operation.mod] ?? ir.zero, value), skill.buffs[operation.mod] ?? ir.zero)
      else if (operation.type === 'add_skill_scalar') {
        skill.scalars[operation.field] = ir.select(gate, ir.add(skill.scalars[operation.field] ?? ir.zero, value), skill.scalars[operation.field] ?? ir.zero)
        scalarWrites.set(operation.field, ir.or(scalarWrites.get(operation.field) ?? ir.zero, ir.and(gate, ir.not(ir.eq(value, ir.zero)))))
      }
      else if (operation.type === 'add_skill_multiplier') {
        // distribute an added multiplier over the hits in proportion to their share
        const applied = ir.and(gate, ir.operation(ScalarOp.lt, ir.zero, skill.multiplier))
        if (skill.hits.length === 0) skill.multiplier = ir.select(applied, ir.add(skill.multiplier, value), skill.multiplier)
        else {
          const ratio = ir.select(applied, ir.div(ir.add(skill.multiplier, value), skill.multiplier), ir.one)
          skill.hits = skill.hits.map((hit) => ({ ...hit, multiplier: ir.mul(hit.multiplier, ratio) }))
          skill.multiplier = sumHits()
        }
      } else if (operation.type === 'add_skill_hit_multiplier' && skill.hits[operation.hitIndex]) {
        skill.hits = skill.hits.map((hit, index) => index === operation.hitIndex ? { ...hit, multiplier: ir.select(gate, ir.add(hit.multiplier, value), hit.multiplier) } : hit)
        skill.multiplier = sumHits()
      } else if (operation.type === 'scale_skill_multiplier') {
        const read = team.scope(row.lane, lane, row.source)
        const scaleReader = team.scaleReader(row.lane, lane)
        const scale = ir.min(team.dsl.scale(effect.condition, read, scaleReader), team.dsl.formulaScale(operation.value, scaleReader))
        const raw = team.dsl.formula(operation.value, read)
        // partial uptime scales the multiplier's distance from 1
        const ratio = ir.select(gate, ir.add(ir.one, ir.mul(ir.sub(raw, ir.one), scale)), ir.one)
        if (skill.hits.length === 0) skill.multiplier = ir.mul(skill.multiplier, ratio)
        else { skill.hits = skill.hits.map((hit) => ({ ...hit, multiplier: ir.mul(hit.multiplier, ratio) })); skill.multiplier = sumHits() }
      }
    }
  }
  // crit damage without a definition or an active write defaults to 1
  for (const key of ['tuneRuptureCritDmg', 'negativeEffectCritDmg'] as const) if (definition[key] === undefined) skill.scalars[key] = ir.select(scalarWrites.get(key) ?? ir.zero, skill.scalars[key]!, ir.one)
  // a sub-hit feature deals its one hit, with the damage entry's type, element and scaling
  if (feature.variant === 'subHit' && feature.hitIndex !== undefined) {
    const entry = feature.damageEntryId ? definition.damageEntries?.find((entry) => entry.id === feature.damageEntryId || entry.replacesEntryId === feature.damageEntryId) : undefined
    const hit = skill.hits[entry?.hitIndex ?? feature.hitIndex]
    if (hit) {
      skill.hits = [{ ...hit, count: 1 }]; skill.multiplier = hit.multiplier
      skill.definition = { ...definition, label: feature.label, ...(entry ? { skillType: entry.skillType, element: entry.element, scaling: entry.scaling } : {}) }
    }
  }
  return skill
}

export interface SkillDamageTerms {
  resShred: Scalar
  defIgnore: Scalar
  defShred: Scalar
  vulnerability: Scalar
  bonus: Scalar
  amplify: Scalar
  critRate: Scalar
  critDamage: Scalar
  resIgnore: Scalar
  finalDamage: Scalar
  finalDamage2: Scalar
  power: Scalar
  flat: Scalar
  level: Scalar
  immune: Scalar
  fixedDamage: Scalar
  baseResistance: number
}

export type DamageMeasurement = (team: PortableTeam, lane: number, skill: PortableSkill,
  multiplier: Scalar, damage: Scalar, terms?: SkillDamageTerms) => Scalar

// compile the formula once per skill for repeated evaluation with candidate stats
export function lowerDamage(
  team: PortableTeam, lane: number, skill: PortableSkill, plane: readonly Scalar[],
  combat: Readonly<Record<string, Scalar>>, multiplier: Scalar, measure?: DamageMeasurement,
): Scalar {
  const { ir } = team, definition = skill.definition, enemy = team.enemy
  const c = (value: number) => ir.constant(value)
  const top = (key: Parameters<typeof finalTopCell>[0]) => plane[finalTopCell(key)]!
  const attribute = (key: Parameters<typeof finalAttributeCell>[0], field: keyof ModBuff) => plane[finalAttributeCell(key, field)]!
  const type = (key: Parameters<typeof finalSkillTypeCell>[0], field: keyof ModBuff) => plane[finalSkillTypeCell(key, field)]!
  const types = (field: keyof ModBuff) => ir.sum([type('all', field), ...[...new Set(definition.skillType)].filter((key) => key !== 'all').map((key) => type(key, field))])
  const layer = (field: keyof ModBuff) => ir.sum([attribute('all', field), attribute(definition.element, field), types(field), skill.buffs[field] ?? ir.zero])
  const scalar = (key: string) => skill.scalars[key] ?? ir.zero
  const percent = (value: Scalar) => ir.add(ir.one, ir.div(value, c(100)))
  // omit zero coefficients to exclude unused stats from the Theory search
  const scaling = [
    [definition.scaling.atk, plane[finalCoreCell('atk', 'final')]!],
    [definition.scaling.hp, plane[finalCoreCell('hp', 'final')]!],
    [definition.scaling.def, plane[finalCoreCell('def', 'final')]!],
    [definition.scaling.energyRegen, top('energyRegen')],
  ] as const
  const basePower = ir.sum(scaling.filter(([coefficient]) => coefficient !== 0).map(([coefficient, value]) => ir.mul(value, c(coefficient))))
  const level = team.dsl.number(team.runtime(lane, 'base.level'))
  const knownLevel = ir.value(level)
  const levelDefense = ir.add(c(800), ir.mul(c(8), level))
  // apply the resistance formula for the ranges below 0%, from 0% to 75%, and at or above 75%
  const resistance = (res: Scalar) => ir.select(ir.operation(ScalarOp.lt, res, ir.zero), ir.sub(ir.one, ir.div(res, c(200))), ir.select(ir.operation(ScalarOp.lt, res, c(75)), ir.sub(ir.one, ir.div(res, c(100))), ir.div(ir.one, ir.add(ir.one, ir.mul(c(5), ir.div(res, c(100)))))))
  // attacker level factor / (attacker level factor + enemy defense after shred and ignore)
  const defense = (ignore: Scalar, shred: Scalar, noEnemy = isNoEnemy(enemy)) => {
    if (noEnemy) return ir.one
    const reduction = ir.mul(ir.sub(ir.one, ir.div(shred, c(100))), ir.sub(ir.one, ir.div(ignore, c(100))))
    return ir.div(levelDefense, ir.add(levelDefense, ir.max(ir.zero, ir.mul(c(enemyDefenseBase(enemy)), reduction))))
  }
  // expected damage over crits, with the crit rate capped at 1
  const average = (normal: Scalar, rate: Scalar, damage: Scalar) => {
    const crit = ir.mul(normal, damage)
    return ir.select(ir.operation(ScalarOp.le, ir.one, rate), crit, ir.add(ir.mul(crit, rate), ir.mul(normal, ir.sub(ir.one, rate))))
  }
  const hitSum = (fn: (hit: PortableSkill['hits'][number]) => Scalar, fallback?: Scalar) => ir.sum((skill.hits.length ? skill.hits : fallback !== undefined ? [{ count: 1, multiplier: fallback }] : []).map((hit) => ir.mul(fn(hit), c(hit.count))))
  if (definition.archetype === 'healing' || definition.archetype === 'shield') {
    const bonus = definition.archetype === 'healing' ? ir.add(top('healingBonus'), scalar('skillHealingBonus')) : ir.add(top('shieldBonus'), scalar('skillShieldBonus'))
    const result = ir.max(ir.one, ir.mul(ir.add(ir.mul(ir.mul(basePower, skill.multiplier), multiplier), skill.flat), percent(bonus)))
    return measure?.(team, lane, skill, multiplier, result) ?? result
  }
  // the immunities active on this lane that match the skill
  let immune = ir.zero
  for (const entry of team.immunities[lane] ?? []) {
    const scope = entry.scope
    const matches = scope.target === 'all' || (scope.target === 'element' && scope.keys.includes(definition.element))
      || (scope.target === 'skillType' && scope.keys.some((key) => definition.skillType.includes(key)))
      || (scope.target === 'negativeEffect' && scope.keys.includes(definition.archetype as NegEffectKey))
    if (matches) immune = ir.or(immune, entry.gate)
  }
  let result = ir.zero
  if (definition.archetype === 'skillDamage') {
    const res = getEnemyRes(enemy, definition.element)
    const resShred = layer('resShred'), resIgnore = layer('resIgnore')
    const defIgnore = ir.add(top('defIgnore'), layer('defIgnore')), defShred = ir.add(top('defShred'), layer('defShred'))
    const vulnerability = ir.add(top('dmgVuln'), layer('dmgVuln')), bonus = ir.add(top('dmgBonus'), layer('dmgBonus'))
    const amplify = ir.add(top('amplify'), layer('amplify')), finalDamage = ir.add(top('finalDmg'), scalar('skillFinalDmg'))
    const total = ir.product([
      isNoEnemy(enemy) ? ir.one : resistance(ir.sub(ir.sub(c(res), resShred), resIgnore)),
      defense(defIgnore, defShred), percent(vulnerability), percent(bonus), percent(amplify), percent(finalDamage), percent(top('finalDmg2')),
    ])
    const critRate = ir.add(top('critRate'), layer('critRate')), critDamage = ir.add(top('critDmg'), layer('critDmg'))
    const rate = ir.div(critRate, c(100)), crit = ir.div(critDamage, c(100))
    const flat = ir.add(top('flatDmg'), skill.flat), fixedDamage = scalar('fixedDmg')
    result = hitSum((hit) => average(ir.mul(ir.add(ir.mul(ir.mul(basePower, hit.multiplier), multiplier), flat), total), rate, crit))
    const totalScale = hitSum((hit) => ir.mul(hit.multiplier, multiplier), ir.one)
    const fixedValue = ir.mul(ir.max(ir.one, fixedDamage), multiplier)
    // fixed damage is split over the hits by multiplier and ignores every other factor except immunity
    const fixed = hitSum((hit) => ir.select(ir.operation(ScalarOp.lt, ir.zero, totalScale),
      ir.div(ir.mul(fixedValue, ir.mul(hit.multiplier, multiplier)), totalScale), fixedValue), ir.one)
    result = ir.select(immune, ir.zero, ir.select(ir.operation(ScalarOp.lt, ir.zero, fixedDamage), fixed, res === 100 ? ir.zero : result))
    return measure?.(team, lane, skill, multiplier, result, { resShred, defIgnore, defShred, vulnerability, bonus, amplify,
      critRate, critDamage, resIgnore, finalDamage, finalDamage2: top('finalDmg2'), power: basePower, flat, level, immune, fixedDamage, baseResistance: res }) ?? result
  } else if (definition.archetype === 'tuneRupture' || definition.archetype === 'hack' || definition.archetype === 'tuneConcord') {
    const kind = definition.archetype
    // Tune Concord reads attribute resistance and bypasses defense
    const concord = kind === 'tuneConcord'
    const res = getEnemyRes(enemy, definition.element)
    if (res === 100) return measure?.(team, lane, skill, multiplier, ir.zero) ?? ir.zero
    const perHit = ir.product([
      resistance(ir.sub(ir.sub(c(res), layer('resShred')), layer('resIgnore'))),
      concord ? ir.one : defense(ir.add(top('defIgnore'), layer('defIgnore')), ir.add(top('defShred'), layer('defShred')), false),
      percent(ir.add(top('dmgVuln'), layer('dmgVuln'))), c(tuneDamageFactor(enemy.class, definition.ignoresOffTune)),
      concord ? ir.one : percent(type(kind, 'dmgBonus')),
      percent(top('tuneBreakBoost')), percent(top('finalDmg')), percent(top('finalDmg2')),
    ])
    // tabulate the level factor when the level is only known at run time
    const tuneLevel = knownLevel === undefined
      ? ir.table(ir.clamp(ir.operation(ScalarOp.round, level), 1, 90), Array.from({ length: 91 }, (_, index) => getTuneLevel(index)))
      : c(getTuneLevel(knownLevel))
    const fallback = concord ? skill.multiplier : skill.scalars.tuneRuptureScale ?? c(definition.tuneRuptureScale ?? 16)
    const rate = kind === 'tuneRupture' ? scalar('tuneRuptureCritRate') : ir.zero
    const critDamage = kind === 'tuneRupture' ? scalar('tuneRuptureCritDmg') : ir.one
    result = hitSum((hit) => average(ir.product([hit.multiplier, multiplier, tuneLevel, perHit]), rate, critDamage), fallback)
  } else {
    const kind = definition.archetype as NegFfctArch
    const element = NEG_EFFECT_ELEM[kind]
    if (!element) throw new Error(`Unknown portable damage archetype ${definition.archetype}`)
    const manualStacks = combat[kind] ?? ir.zero
    const stacks = definition.stackMode === 'fixedMax' ? c(definition.stackMax ?? getNegEffectDef(kind)) : manualStacks
    const additional = kind === 'electroFlare' ? combat.electroRage ?? ir.zero : ir.zero
    let levelUnit = knownLevel === undefined ? ir.zero : c(getNegBase(kind, knownLevel, 1, { fixedMv: 1 }))
    if (knownLevel === undefined) {
      // interpolate the base damage geometrically between level anchors when the level is only known at run time
      const anchors = [1, 20, 40, 50, 60, 70, 80, 90]
      for (let index = anchors.length - 2; index >= 0; index--) {
        const low = anchors[index]!, high = anchors[index + 1]!
        const start = getNegBase(kind, low, 1, { fixedMv: 1 }), end = getNegBase(kind, high, 1, { fixedMv: 1 })
        const progress = ir.div(ir.sub(level, c(low)), c(high - low))
        const curve = ir.mul(c(start), ir.operation(ScalarOp.pow, c(end / start), progress))
        const matches = ir.and(ir.operation(ScalarOp.le, c(low), level), ir.operation(ScalarOp.le, level, c(high)))
        levelUnit = ir.select(matches, curve, levelUnit)
      }
    }
    // evaluate Spectro Frazzle and Aero Erosion directly and look up the other negative effects by stack count
    const negativeBase = (value: Scalar) => {
      const ordinary = kind === 'spectroFrazzle'
        ? ir.select(ir.operation(ScalarOp.le, value, c(10)),
          ir.add(c(209.9), ir.mul(c(895.8), value)),
          ir.mul(c(getNegBase(kind, 90, 10)), ir.add(ir.one, ir.div(ir.sub(value, c(10)), c(3)))))
        : kind === 'aeroErosion'
          ? ir.select(ir.eq(value, ir.one), c(1655.1), ir.sub(ir.mul(c(4133.45), value), c(4132.37)))
          : knownLevel === undefined
            ? ir.mul(ir.table(value, Array.from({ length: 20 }, (_, stacks) => getNegBase(kind, 90, stacks) / getNegBase(kind, 90, 1, { fixedMv: 1 }))), levelUnit)
            : ir.table(value, Array.from({ length: 20 }, (_, stacks) => getNegBase(kind, knownLevel, stacks)))
      const fixed = ir.mul(scalar('fixedMv'), levelUnit)
      return ir.select(ir.operation(ScalarOp.lt, ir.zero, value), definition.fixedMv !== undefined ? fixed : ordinary, ir.zero)
    }
    const res = getEnemyRes(enemy, element)
    if (res === 100) return measure?.(team, lane, skill, multiplier, ir.zero) ?? ir.zero
    const multiplierValue = ir.product([
      ir.add(negativeBase(stacks), negativeBase(additional)), percent(ir.add(type(kind, 'amplify'), skill.buffs.amplify ?? ir.zero)), percent(types('dmgBonus')), percent(top('finalDmg')), percent(top('finalDmg2')),
      isNoEnemy(enemy) ? ir.one : resistance(ir.sub(ir.sub(ir.sub(c(res), attribute('all', 'resShred')), attribute(element, 'resShred')), types('resShred'))),
      defense(ir.add(types('defIgnore'), skill.buffs.defIgnore ?? ir.zero), ir.sum([top('defShred'), attribute('all', 'defShred'), attribute(element, 'defShred'), types('defShred')])),
      ir.add(ir.one, plane[finalNegativeCell(kind, 'multiplier')]!), percent(ir.sum([top('dmgVuln'), attribute('all', 'dmgVuln'), attribute(element, 'dmgVuln'), types('dmgVuln')])),
    ])
    const rate = ir.add(scalar('negativeEffectCritRate'), ir.div(plane[finalNegativeCell(kind, 'critRate')]!, c(100)))
    const damage = ir.add(scalar('negativeEffectCritDmg'), ir.div(plane[finalNegativeCell(kind, 'critDmg')]!, c(100)))
    result = hitSum((hit) => average(ir.product([hit.multiplier, multiplier, multiplierValue]), rate, damage), ir.one)
  }
  result = ir.select(immune, ir.zero, result)
  return measure?.(team, lane, skill, multiplier, result) ?? result
}
