/*
  Author: Runor Ewhro
  description: tests stat recognition against printed names, legal rolls, and common ocr errors.
*/

import { describe, expect, it } from 'vitest'
import {
  costForMain,
  namesMain,
  namesSubstat,
  readSubstat,
  readSubstats,
  resolveMainByValue,
  resolveMainKey,
  latinLabel,
  jaLabel,
  zhHantLabel,
} from '@/engine/echoParser/statReading'

describe('substat lines', () => {
  it.each([
    ['Crit. Rate 8.1%', 'critRate', 8.1],
    ['Crit. DMG 19.8%', 'critDmg', 19.8],
    ['ATK 40', 'atkFlat', 40],
    ['ATK 10.1%', 'atkPercent', 10.1],
    ['HP 320', 'hpFlat', 320],
    ['HP 6.4%', 'hpPercent', 6.4],
    ['DEF 50', 'defFlat', 50],
    ['DEF 9%', 'defPercent', 9],
    ['Energy Regen 10%', 'energyRegen', 10],
    ['Basic Attack DMG Bonus 9.4%', 'basicAtk', 9.4],
    ['Heavy Attack DMG Bonus 7.9%', 'heavyAtk', 7.9],
  ])('reads %s', (row, key, value) => {
    expect(readSubstat(row)).toMatchObject({ key, value, fix: 'exact' })
  })

  it('reads a wrapped label whose second line lands after the number', () => {
    expect(readSubstat('Resonance Liberation 8.6% DMG Bonus')).toMatchObject({ key: 'resonanceLiberation', value: 8.6 })
    expect(readSubstat('Resonance Skill DMG 10.9% Bonus a')).toMatchObject({ key: 'resonanceSkill', value: 10.9 })
  })

  it('reads a wrapped label that lost its second line', () => {
    expect(readSubstat('Resonance Skill DMG 7.9%')).toMatchObject({ key: 'resonanceSkill', value: 7.9 })
  })

  it('accepts a letter slip in a long label', () => {
    expect(readSubstat('Crit. MG 17.4%')).toMatchObject({ key: 'critDmg', value: 17.4 })
    expect(readSubstat('Enengy Regen 9.2%')).toMatchObject({ key: 'energyRegen', value: 9.2 })
  })

  it('passes a short label read with a slip to the ink-shape reader', () => {
    expect(readSubstat('AK 40')).toBeNull()
    expect(readSubstat('DE 50')).toBeNull()
    expect(namesSubstat('DE')).toBe(false)
    expect(namesSubstat('DEF')).toBe(true)
  })

  it('does not match a short name to another short name', () => {
    expect(readSubstat('HP 470')?.key).toBe('hpFlat')
    expect(readSubstat('DEF 60')?.key).toBe('defFlat')
  })

  it('reads both prints of the DEF% fifth roll as the same exact roll', () => {
    expect(readSubstat('DEF 11.8%')).toMatchObject({ key: 'defPercent', value: 11.9, fix: 'exact' })
    expect(readSubstat('DEF 11.9%')).toMatchObject({ key: 'defPercent', value: 11.9, fix: 'exact' })
  })

  it('corrects a 7 read as a 1', () => {
    expect(readSubstat('Crit. Rate 1.5%')).toMatchObject({ key: 'critRate', value: 7.5, fix: 'corrected' })
  })

  it('corrects a dropped decimal point', () => {
    expect(readSubstat('Crit. DMG 186%')).toMatchObject({ key: 'critDmg', value: 18.6, fix: 'corrected' })
  })

  it('selects flat or percent by the roll when the % sign is lost', () => {
    expect(readSubstat('ATK 8.6')).toMatchObject({ key: 'atkPercent', value: 8.6 })
    expect(readSubstat('DEF 10')).toMatchObject({ key: 'defPercent', value: 10 })
  })

  it('does not match an unreadable label by its number', () => {
    expect(readSubstat('## 430')).toBeNull()
    expect(readSubstat('## 13.8%')).toBeNull()
  })

  it('snaps only a read next to one roll', () => {
    expect(readSubstat('Crit. Rate 8.2%')).toMatchObject({ key: 'critRate', value: 8.1, fix: 'snapped' })
    // the midpoint between legal rolls is refused
    expect(readSubstat('Crit. Rate 8.4%')).toBeNull()
  })

  it('reads a merged glyph as one slip', () => {
    expect(readSubstat('Cnt. DMG', '18.6%')).toMatchObject({ key: 'critDmg', value: 18.6, fix: 'exact' })
  })

  it('accepts a damaged label only with an exact roll of its one stat', () => {
    expect(readSubstat('Cnt. OMG', '12.6%')).toMatchObject({ key: 'critDmg', value: 12.6, looseLabel: true })
    expect(readSubstat('Cnt. OMG', '12.9%')).toBeNull()
  })

  it('does not snap a flat stat', () => {
    expect(readSubstat('ATK 45')).toBeNull()
  })

  it('ignores a line without a number', () => {
    expect(readSubstat('Crit. Rate')).toBeNull()
    expect(readSubstat('')).toBeNull()
  })

  it('selects the better of two readings of one stat', () => {
    expect(readSubstats(['Crit. Rate 8.4%', 'Crit. Rate 8.1%'])).toEqual({ critRate: 8.1 })
  })
})

describe('main stat', () => {
  it.each([
    ['Crit. DMG', 4, 'critDmg'],
    ['Crit. Rate', 4, 'critRate'],
    ['Healing Bonus', 4, 'healingBonus'],
    ['Havoc DMG Bonus', 3, 'havoc'],
    ['Energy Regen', 3, 'energyRegen'],
    ['ATK', 3, 'atkPercent'],
    ['HP', 1, 'hpPercent'],
    ['DEF', 1, 'defPercent'],
  ])('reads %s on a %i-cost echo', (label, cost, key) => {
    expect(resolveMainKey(label, cost)).toBe(key)
  })

  it('refuses a main stat the cost cannot have', () => {
    expect(resolveMainKey('Electro DMG Bonus', 4)).toBeNull()
    expect(resolveMainKey('Crit. Rate', 1)).toBeNull()
  })

  it('refuses noise', () => {
    expect(resolveMainKey('blag', 1)).toBeNull()
  })

  it('rejects a short label with a wrong letter, as produced by noise', () => {
    expect(resolveMainKey('Cot hE', 4)).toBeNull()
    expect(resolveMainKey('at', 3)).toBeNull()
    expect(resolveMainKey('Crit DMC', 4)).toBe('critDmg')
  })

  it('returns the cost of a main stat with only one possible cost', () => {
    expect(costForMain('Electro DMG Bonus')).toBe(3)
    expect(costForMain('Crit. DMG')).toBe(4)
    expect(costForMain('ATK')).toBeNull()
  })

  it('reads a main stat label at any cost', () => {
    expect(namesMain('Crit. DMG')).toBe(true)
    expect(namesMain('Havoc DMG Bonus')).toBe(true)
    expect(namesMain('Cot hE')).toBe(false)
  })
})

describe('main stat by its printed value', () => {
  it.each([
    ['44', 4, 'critDmg'],
    ['22%', 4, 'critRate'],
    ['41.5', 4, 'defPercent'],
    ['26.0%', 4, 'healingBonus'],
    ['32', 3, 'energyRegen'],
    ['38', 3, 'defPercent'],
    ['22.8', 1, 'hpPercent'],
  ])('settles %s on a %i-cost echo', (value, cost, key) => {
    expect(resolveMainByValue('', value, cost)).toBe(key)
  })

  it('uses a loose label to select among mains that share the value', () => {
    expect(resolveMainByValue('Havc DMG Bnus', '30', 3)).toBe('havoc')
    expect(resolveMainByValue('AK', '18', 1)).toBe('atkPercent')
    expect(resolveMainByValue('Cot hE', '33', 4)).toBe('hpPercent')
  })

  it('leaves a shared value unresolved without a label', () => {
    expect(resolveMainByValue('', '30', 3)).toBeNull()
    expect(resolveMainByValue('', '33', 4)).toBeNull()
  })

  it('refuses a value the cost cannot have', () => {
    expect(resolveMainByValue('', '44', 3)).toBeNull()
    expect(resolveMainByValue('', '', 4)).toBeNull()
  })
})

describe('substat lines read in two halves', () => {
  it('reads the number from its own crop', () => {
    expect(readSubstat('Energy Regen', '10.8%')).toMatchObject({ key: 'energyRegen', value: 10.8, fix: 'exact' })
    expect(readSubstat('DEF', '60')).toMatchObject({ key: 'defFlat', value: 60 })
  })

  it('reads a wrapped label whole', () => {
    expect(readSubstat('Resonance Liberation DMG Bonus', '8.6%')).toMatchObject({ key: 'resonanceLiberation', value: 8.6 })
  })

  it('uses a number inside the label when its own read is empty', () => {
    expect(readSubstat('Crit. DMG 21%', '')).toMatchObject({ key: 'critDmg', value: 21 })
  })
})

describe('a stray word from the row above', () => {
  it('reads the label next to a stray word', () => {
    expect(readSubstat('ATK Lad dh', '10.1%')).toMatchObject({ key: 'atkPercent', value: 10.1 })
    expect(readSubstat('Bonus HP', '7.9%')).toMatchObject({ key: 'hpPercent', value: 7.9 })
  })

  it('does not read a stat from the stray word alone', () => {
    expect(readSubstat('Lad dh', '10.1%')).toBeNull()
  })
})

describe('traditional chinese labels', () => {
  // reads of the chi_tra model on the chinese bench cards
  it.each([
    ['暴擊傷害', 'Crit. DMG'],
    ['暴擊', 'Crit. Rate'],
    ['攻擊', 'ATK'],
    ['生命', 'HP'],
    ['防', 'DEF'],
    ['共效率', 'Energy Regen'],
    ['攻傷害加成', 'Basic Attack DMG Bonus'],
    ['擊傷害', 'Crit. DMG'],
    ['重擊傷害加成', 'Heavy Attack DMG Bonus'],
    ['共技能傷害加成', 'Resonance Skill DMG Bonus'],
    ['共解放傷害加成', 'Resonance Liberation DMG Bonus'],
    ['冷凝傷害加成', 'Glacio DMG Bonus'],
    ['滅傷害加成', 'Havoc DMG Bonus'],
    ['導電 傷害 加 成', 'Electro DMG Bonus'],
  ])('reads %s as %s', (read, label) => {
    expect(zhHantLabel(read)).toBe(label)
  })

  it.each(['', '放', '生', '攻', '傷害加成', 'sito'])('matches nothing for %j', (read) => {
    expect(zhHantLabel(read)).toBeNull()
  })

  it('passes its english label to the substat reader', () => {
    expect(readSubstat(zhHantLabel('攻擊')!, '50')).toMatchObject({ key: 'atkFlat', value: 50 })
    expect(readSubstat(zhHantLabel('攻擊')!, '7.9%')).toMatchObject({ key: 'atkPercent', value: 7.9 })
  })
})

describe('japanese labels', () => {
  it.each([
    ['攻撃力', 'ATK'],
    ['HP', 'HP'],
    ['防御力', 'DEF'],
    ['共鳴効率', 'Energy Regen'],
    ['クリティカル', 'Crit. Rate'],
    ['クリティカルダメージ', 'Crit. DMG'],
    ['通常攻撃ダメージアップ', 'Basic Attack DMG Bonus'],
    ['共鳴スキルダメージアップ', 'Resonance Skill DMG Bonus'],
    ['共鳴解放ダメージアップ', 'Resonance Liberation DMG Bonus'],
    ['焦熱ダメージアップ', 'Fusion DMG Bonus'],
    // a long label with one lost character is matched
    ['動ダメージアップ', 'Aero DMG Bonus'],
    ['クリティカルダメジ', 'Crit. DMG'],
  ])('reads %s as %s', (read, label) => {
    expect(jaLabel(read)).toBe(label)
  })

  it('matches only substat names on a substat row', () => {
    // "重撃" misread as "電撃" is as close to electro as to heavy attack, which ties
    expect(jaLabel('電撃ダメージアップ')).toBeNull()
    expect(jaLabel('電撃ダメージアップ', true)).toBe('Heavy Attack DMG Bonus')
    expect(jaLabel('焦熱ダメージアップ', true)).toBeNull()
    expect(zhHantLabel('熱熔傷害加成', true)).toBeNull()
  })

  it('matches nothing for a shared tail or a short fragment', () => {
    expect(jaLabel('ダメージアップ')).toBeNull()
    expect(jaLabel('攻撃')).toBeNull()
    expect(jaLabel('')).toBeNull()
  })
})

describe('spanish labels', () => {
  it.each([
    ['Prob CRIT', 'Crit. Rate'],
    ['Dao CRIT', 'Crit. DMG'],
    ['Dano CRIT', 'Crit. DMG'],
    ['Regen de energa', 'Energy Regen'],
    ['Bonif de ATQ bsico', 'Basic Attack DMG Bonus'],
    ['Bonif de ATQ cargado', 'Heavy Attack DMG Bonus'],
    ['Bonif de habilidad de resonancia', 'Resonance Skill DMG Bonus'],
    ['Bonif de liberacin de resonancia', 'Resonance Liberation DMG Bonus'],
    ['ATQ', 'ATK'],
    ['PS', 'HP'],
    ['DEF', 'DEF'],
  ])('reads %s as %s', (read, label) => {
    expect(latinLabel('es', read, true)).toBe(label)
  })

  it('reads the main stats that print only on the main line', () => {
    expect(latinLabel('es', 'Bonif de Dao Gelio')).toBe('Glacio DMG Bonus')
    expect(latinLabel('es', 'Bonif de Dao Destruccin')).toBe('Havoc DMG Bonus')
    expect(latinLabel('es', 'Bonif de curacin')).toBe('Healing Bonus')
    expect(latinLabel('es', 'Bonif de Dao Gelio', true)).toBeNull()
  })

  it('matches nothing for a short label with a wrong letter', () => {
    expect(latinLabel('es', 'AQ', true)).toBeNull()
    expect(latinLabel('es', 'P5', true)).toBeNull()
    expect(latinLabel('de', 'VID', true)).toBeNull()
  })

  it('reads a short label before stray letters of the next row', () => {
    expect(latinLabel('es', 'ATQ oo', true)).toBe('ATK')
    expect(latinLabel('es', 'ATQ j ns', true)).toBe('ATK')
    expect(latinLabel('es', 'ATQ cargado', true)).toBeNull()
  })
})

describe('german labels', () => {
  it.each([
    ['Krit. Rate', 'Crit. Rate'],
    ['Krit. SCH', 'Crit. DMG'],
    ['Energieregeneration', 'Energy Regen'],
    ['SCHBonus des Standardangriffs', 'Basic Attack DMG Bonus'],
    ['SCHBonus des Schweren Angriffs', 'Heavy Attack DMG Bonus'],
    ['SCHBonus des ResonanzSkills', 'Resonance Skill DMG Bonus'],
    ['SCHBonus der Resonanzbefreiung', 'Resonance Liberation DMG Bonus'],
    ['ANG', 'ATK'],
    ['LP', 'HP'],
    ['VTD', 'DEF'],
  ])('reads %s as %s', (read, label) => {
    expect(latinLabel('de', read, true)).toBe(label)
  })

  it('reads the main stats that print only on the main line', () => {
    expect(latinLabel('de', 'SpectroSCHBonus')).toBe('Spectro DMG Bonus')
    expect(latinLabel('de', 'ElectroSCHBonus')).toBe('Electro DMG Bonus')
    expect(latinLabel('de', 'ChaosSCHBonus')).toBe('Havoc DMG Bonus')
    expect(latinLabel('de', 'Heilungsbonus')).toBe('Healing Bonus')
    expect(latinLabel('de', 'SpectroSCHBonus', true)).toBeNull()
  })
})
