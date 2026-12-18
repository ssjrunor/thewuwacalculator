/*
  Author: Runor Ewhro
  description: collects editor controls, opening values, and recipient activation paths.
*/

import type { EquipmentVariants, RuntimeValue } from '../types.ts'
import { makeScenarioTeam, type CombatScenario, type ScenarioTeamMember } from '../../../domain/entities/combatScenario'
import { initEchoSetD } from '../../../data/gameData/echoSets/effects.ts'
import { mkActRt, mkPartRtLkp } from '../../runtime/runtimeAdapters.ts'
import { negEffectsFor } from '../../gameData/negativeEffects.ts'
import { rotationStateChoices, scenarioOpeningValues } from '../../rotation/openingChoices.ts'
import { listEffectsFor } from '../../../data/catalog/gameDataService.ts'
import { activeOtherTargetGroups } from '../../effects/activeOtherTargets.ts'
import { listRtSrcRef, makeSourceCat } from '../../services/runtimeSourceService.ts'

// the rotation editor's states for this scenario and their opening values in Generate Preamble, with the scenario's
// own values (a seat's resonance mode) applied; every write is one the editor can make
interface EditorSourceInput {
  scenario: CombatScenario
  resonators: RuntimeValue
  echoes: RuntimeValue
  sonataDefinitions: RuntimeValue
}

function editorSources({ scenario, resonators, echoes, sonataDefinitions }: EditorSourceInput): RuntimeValue {
  initEchoSetD(sonataDefinitions)
  const actRt = mkActRt(scenario)
  if (!actRt) throw new Error('Scenario has no active member runtime')
  const runtimesById = { ...mkPartRtLkp(scenario), [actRt.id]: actRt }
  const preambleChoices = rotationStateChoices(actRt, runtimesById, scenario.target.id)
  // an enemy effect the team resolves at a fixed stack count (Glacio Bite) has no stacks to write, and the resolver
  // applies its status updates
  const fixedStatuses = new Set(negEffectsFor(actRt, runtimesById)
    .filter((effect) => !effect.sliderVisible).map((effect) => effect.key))
  // a control of an Active Other buff, which the app pins to the active member when it turns on; activation paths are
  // source-qualified, because separate members can have the same equipment control
  const activeOtherControls = new Set<string>()
  const equipmentEffects: RuntimeValue = {}
  const negativeCapControls = new Set<string>()
  const capDependencies = (condition: RuntimeValue, sourceId: string): void => {
    if (!condition || typeof condition !== 'object') return
    if (typeof condition.path === 'string') {
      const path = condition.path.replace(/^(sourceRuntime|runtime)\./, '')
      if (path.startsWith('state.')) {
        const owners = condition.from === 'sourceRuntime' || condition.path.startsWith('sourceRuntime.')
          ? [sourceId] : Object.keys(runtimesById)
        for (const owner of owners) negativeCapControls.add(`${owner}|runtime.${path}`)
      }
    }
    for (const value of Object.values(condition)) {
      if (Array.isArray(value)) value.forEach(part => capDependencies(part, sourceId))
      else if (value && typeof value === 'object') capDependencies(value, sourceId)
    }
  }
  for (const runtime of Object.values(runtimesById) as RuntimeValue[]) {
    for (const source of resonators[runtime.id]?.details?.negativeEffectSources ?? []) {
      capDependencies(source.enabledWhen, runtime.id)
    }
    const sources = [...listRtSrcRef(runtime), ...(runtime.build.weapon.id ? [{ type: 'weapon' as const, id: runtime.build.weapon.id }] : []),
      ...[...new Set((runtime.build.echoes as RuntimeValue[]).flatMap((echo) => echo ? [echo.set] : []))]
        .map((set) => ({ type: 'echoSet' as const, id: String(set) }))]
    equipmentEffects[runtime.id] = sources.filter(source => source.type !== 'resonator')
      .flatMap(source => listEffectsFor(source.type, source.id))
    for (const group of activeOtherTargetGroups(sources.flatMap((source) => listEffectsFor(source.type, source.id)))) {
      for (const path of group.paths) if (path.startsWith('state.controls.')) activeOtherControls.add(`${runtime.id}|runtime.${path}`)
    }
  }
  const equipmentFeatures = Object.fromEntries(Object.values(runtimesById).map(runtime => [runtime.id,
    makeSourceCat(runtime).features.filter(feature => feature.source.type === 'echoSet')]))
  return { resonators, echoes, equipmentFeatures, equipmentEffects, preambleChoices, preambleValues: scenarioOpeningValues(runtimesById),
    fixedStatuses, activeOtherControls, negativeCapControls, effectControls: {}, castControls: {} }
}

export function prepareEditorSources(input: EditorSourceInput, equipment?: EquipmentVariants): RuntimeValue {
  const base = editorSources(input)
  const seat = input.scenario.team.members.find(member => member.resonatorId === equipment?.resonatorId)
  if (!equipment || !seat) return base
  const withLoadout = (loadout: ScenarioTeamMember['loadout']) => editorSources({ ...input, scenario: {
    ...input.scenario, team: makeScenarioTeam(input.scenario.team.members.map(member => member === seat ? { ...member, loadout } : member)),
  } })
  const variants = [base, ...equipment.loadouts.map(echoes => withLoadout({ ...seat.loadout, echoes: [...echoes] }))]
  const weapon = seat.loadout.weapon
  // a variant weapon supplies its own controls; enemy status policy uses the equipped loadout
  const weapons = (equipment.weapons ?? []).filter(([id]) => id !== String(weapon.id)).map(([id, rank]) => ({
    owns: (text: string) => text.includes(`weapon:${id}:`),
    sources: withLoadout({ ...seat.loadout, weapon: { ...weapon, id, rank } }),
  }))
  const choices = new Map<string, RuntimeValue>()
  const offer = (choice: RuntimeValue) => {
    const key = `${choice.resonatorId}|${choice.state.controlKey}`
    if (!choices.has(key)) choices.set(key, choice)
  }
  for (const variant of variants) for (const choice of variant.preambleChoices) offer(choice)
  for (const { owns, sources } of weapons) for (const choice of sources.preambleChoices) {
    if (owns(String(choice.state.controlKey))) offer(choice)
  }
  const controls = (field: 'fixedStatuses' | 'activeOtherControls' | 'negativeCapControls') =>
    new Set<string>([...variants.flatMap(variant => [...variant[field]]),
      ...weapons.flatMap(({ owns, sources }) => [...sources[field]].filter(owns))])
  const equipmentFeatures = Object.fromEntries(Object.keys(base.equipmentFeatures).map(id => {
    const features = variants.flatMap(variant => variant.equipmentFeatures[id] ?? [])
    return [id, [...new Map(features.map(feature => [feature.id, feature])).values()]]
  }))
  return { ...base, equipmentFeatures, preambleChoices: [...choices.values()],
    preambleValues: (choice: RuntimeValue) => {
      for (const variant of variants) {
        const value = variant.preambleValues?.(choice)
        if (value !== undefined) return value
      }
      for (const { owns, sources } of weapons) {
        if (!owns(String(choice.state.controlKey))) continue
        const value = sources.preambleValues?.(choice)
        if (value !== undefined) return value
      }
    },
    fixedStatuses: controls('fixedStatuses'), activeOtherControls: controls('activeOtherControls'),
    negativeCapControls: controls('negativeCapControls'),
  }
}
