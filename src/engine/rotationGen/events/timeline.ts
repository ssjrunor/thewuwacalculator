/*
  Author: Runor Ewhro
  description: replays reference timeline events through team kit and effect rules.
*/

import type { RuntimeValue } from '../types.ts'
import type { ActionPlan, ActionTimeline } from '../../../domain/rotationActions/types'
import { PlanTranslationError } from '../planCoverage'
import { advanceEffectState, createEffectState, findAction, holdEffect, holdStatus,
  playCast, playHpCost, playInfliction, playSupport, playSwap, playTick } from './execute.ts'
import { echoAction, equippedEchoActionId } from '../gear/echo.ts'
import { readTimeline } from '../../../domain/rotationActions/timelines.ts'
import { omit } from '../omissions'

// the statuses whose damage the calculator has a feature for
const TICKED = new Set(['spectroFrazzle', 'aeroErosion', 'fusionBurst', 'glacioChafe', 'electroFlare'])
// negative statuses whose stacks come from the reference timeline
const HELD = new Set([...TICKED, 'havocBane', 'electroRage', 'heliacalEmber'])
// Shifting is active on the reference timeline until the break; equipment responds to each reapplication, including
// Glint of Clouds, as a separate event
const SHIFTING = new Set(['tuneStrainShifting', 'tuneRuptureShifting', 'tuneHackShifting', 'tuneConcordShifting'])
const shiftingOf = (name?: string): string | undefined => {
  const match = /^Tune (Strain|Rupture|Hack|Concord) - Shifting$/.exec(name ?? '')
  return match ? `tune${match[1]}Shifting` : undefined
}

// kit operations the timeline already accounts for: what was cast, inflicted, healed or shared
const TIMELINE_OPS = new Set(['queueAction', 'cancelPendingAction', 'heal', 'shield', 'applyStatus', 'emitHit',
  'grantUnisonBoon', 'takeUnisonBoon', 'sendOthersOff', 'translationGap'])
// kit operations on one effect: kept only for effects the timeline does not govern
const EFFECT_OPS = new Set(['grantEffect', 'removeEffect', 'setEffectStacks', 'decrementEffectStacks', 'consumeEffect',
  'increaseEffectCap', 'endEffectOnSwap', 'extendEffect', 'queueHandoffEffect'])

const normalizeName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

function* withMarkerAfterBreak(events: RuntimeValue[], breaksAt: Map<number, number>) {
  const deferred: [number, RuntimeValue][] = []
  for (const [index, event] of events.entries()) {
    const breakIndex = breaksAt.get(event[0])
    if (breakIndex != null && index < breakIndex && event[1] === 'state' &&
      event[3] === 'Interfered Marker' && event[4] > 0) {
      deferred.push([index, event])
      continue
    }
    yield [index, event] as const
    if (index === breakIndex && deferred.length) {
      yield* deferred
      deferred.length = 0
    }
  }
}

// the timeline for this scenario's scored seat and sequence, if the plan has one
export function timelineFor(plan: ActionPlan, seat: number, sequence: number, policy?: RuntimeValue): ActionTimeline | null {
  const exact = readTimeline(plan.timelines, seat, sequence)
  if (exact || !policy?.allowPartial || !plan.timelines) return exact
  const candidates = Object.keys(plan.timelines.runs).map(key => key.split(':').map(Number))
    .filter(([slot, value]) => slot === seat && Number.isInteger(value) && value < sequence).map(([, value]) => value)
    .sort((a, b) => b - a)
  for (const candidate of candidates) {
    const timeline = readTimeline(plan.timelines, seat, candidate)
    if (!timeline) continue
    omit(policy, 'sequence-timeline-fallback', { resonatorId: plan.team[seat].resonatorId,
      requestedSequence: sequence, timelineSequence: candidate })
    return timeline
  }
  return null
}

// each kit as the timeline replays it: effects the timeline governs (and every negative status) become plain holders
// the timeline sets, and only rules on the rest run
export function timelineKits(rulesets: RuntimeValue, plan: ActionPlan, timeline?: ActionTimeline): RuntimeValue {
  const observed = new Map<string, Set<string>>()
  for (const event of timeline?.events ?? []) if (event[1] === 'infliction' && event[5] != null) {
    const owner = String(plan.team[event[2]].resonatorId)
    const statuses = observed.get(owner) ?? new Set<string>()
    statuses.add(event[3])
    observed.set(owner, statuses)
  }
  return Object.fromEntries(Object.entries(rulesets as Record<string, RuntimeValue>).map(([id, rules]) => {
    const owned = new Set(plan.timelines?.owns[id] ?? [])
    const governed = new Set(Object.entries(rules.effects as Record<string, RuntimeValue>)
      .filter(([, effect]) => !effect.replayLifecycle && (effect.name && owned.has(effect.name) || effect.status ||
        [...HELD].some(status => normalizeName(status) === normalizeName(effect.name ?? '')) || /^Tune (?:Strain|Rupture|Hack) - /.test(effect.name)))
      .map(([effectId]) => Number(effectId)))
    const refreshableEffect = (effectId: string): boolean => {
      const effect = rules.effects[effectId]
      return governed.has(Number(effectId)) && effect?.maxStacks === 1 && effect?.duration != null &&
        !effect?.status && !effect?.stackDurationIndividually && !effect?.responseKind
    }
    const effects = Object.fromEntries(Object.entries(rules.effects as Record<string, RuntimeValue>).map(([effectId, effect]) =>
      [effectId, governed.has(Number(effectId)) ? { name: effect.name, recipient: effect.recipient,
        endsOn: effect.endsOn,
        // another kit can grant this same shared effect natively, so its signal stays intrinsic even when this
        // owner's holder follows the timeline
        responseKind: effect.responseKind,
        // retain trigger modifiers for timeline-governed stacks; equipment reads trigger inputs that scale with the
        // source's stats
        triggerModifiers: effect.triggerModifiers,
        triggerModifiersPerStack: effect.triggerModifiersPerStack,
        triggerModifiersAtMax: effect.triggerModifiersAtMax,
        maxStacks: effect.maxStacks, ...(refreshableEffect(effectId) ? { duration: effect.duration } : {}) } : effect]))
    // the timeline sets a status's stacks, but only the kit records each application (a reapplication at the cap
    // changes no stacks), so an inflicting operation stays as a signal
    const inflicts = new Set<string>()
    const statusOf = (operation: RuntimeValue): string | undefined => operation.op === 'applyStatus' ? operation.status
      : operation.op === 'grantEffect' ? rules.effects[operation.effect]?.status?.key ??
        (rules.effects[operation.effect]?.name === 'Heliacal Ember' ? 'heliacalEmber' : shiftingOf(rules.effects[operation.effect]?.name)) : undefined
    const signal = (operation: RuntimeValue): RuntimeValue => {
      // recorded casts already encode cancelled hits. native effect lifecycles
      // still need their sentOff callbacks, without cancelling those casts again
      if (operation.op === 'sendOthersOff') return { op: 'signalSentOff' }
      const status = statusOf(operation)
      if (!status || !HELD.has(status) && !SHIFTING.has(status)) return operation
      if (HELD.has(status)) inflicts.add(status)
      return { op: 'signalStatus', status, ...SHIFTING.has(status) ? { negative: false } : {},
        ...operation.op === 'grantEffect' ? { effect: operation.effect, stacks: operation.stacks ?? 1 } : {} }
    }
    // a single-stack buff can be granted again without changing its snapshot; retain the kit trigger for duration
    // refreshes, and timeline snapshots set stacks
    const refreshable = (operation: RuntimeValue): boolean => operation.op === 'grantEffect' &&
      refreshableEffect(String(operation.effect))
    const kept = (operation: RuntimeValue) => operation.op === 'signalStatus' || operation.op === 'signalSentOff' || operation.refreshOnly === true ||
      operation.op === 'grantEffect' && rules.effects[operation.effect]?.replayGrants === true || !TIMELINE_OPS.has(operation.op) &&
      !(EFFECT_OPS.has(operation.op) && governed.has(Number(operation.effect)))
    const ruleList = (rules.rules as RuntimeValue[]).map((rule) => ({ ...rule, operations: rule.operations
      .map((operation: RuntimeValue) => {
        const signaled = signal(operation)
        return signaled !== operation ? signaled : refreshable(operation) && !rules.effects[operation.effect]?.replayGrants
          ? { ...operation, refreshOnly: true } : operation
      }).filter((operation: RuntimeValue) => kept(operation) && !(operation.op === 'signalStatus' &&
        observed.get(id)?.has(operation.status))) }))
      .filter((rule) => rule.operations.length)
    return [id, { ...rules, effects, sourceEffects: rules.effects, rules: ruleList, clockRules: [], enemyStatuses: {}, statusConversions: {}, governed, inflicts }]
  }))
}

// resolve special Tune Break and Echo markers first; ambiguous named actions prefer a variant containing every landed
// hit
function resolveActionId(member: RuntimeValue, name: string, landed: number): number {
  if (name === '#tuneBreak') return member.ruleset.tuneBreakAction
  if (name === '#echo') {
    const id = equippedEchoActionId(member)
    if (id == null || !echoAction(member.source.echoes.main, id)) throw new PlanTranslationError({ code: 'missing-action-binding',
      resonatorId: String(member.ruleset.resonatorId), action: 'equipped Echo', message: 'The equipped Echo has no action' })
    return id
  }
  const found = Object.entries(member.ruleset.actions as Record<string, RuntimeValue>)
    .filter(([, action]) => normalizeName(action.name) === normalizeName(name))
  // a name two forms share: the one with room for every hit that landed
  if (found.length > 1) {
    const exact = found.filter(([, action]) => action.name === name)
    const candidates = exact.length ? exact : found
    const fits = candidates.filter(([, action]) => action.events.filter((event: RuntimeValue) => event.damage).length >= landed)
    return Number((fits[0] ?? candidates[0])[0])
  }
  try { return findAction(member, name)[0] }
  catch (error) {
    if (error instanceof PlanTranslationError && omit(member.source, 'missing-action-binding', { resonatorId: String(member.ruleset.resonatorId), action: name })) return -1
    throw error
  }
}

// replays the reference's solve: its casts, landed hits, swaps, breaks and the kit states it held, frame for frame.
// equipment rules and the effects the timeline does not govern still run. `writable` names the enemy and team paths
// the rotation editor can write
export function playTimeline(kits: RuntimeValue, combat: RuntimeValue, timeline: ActionTimeline, writable: Set<string>, fixedStatuses: Set<string>): RuntimeValue {
  const seat = (slot: number): number => combat.members[slot].resonatorId
  const first = (timeline.events as RuntimeValue[]).find((event) => event[1] === 'swap')
  if (first) combat.initialOnFieldResonatorId = seat(first[2])
  const tail = Math.max(0, ...(Object.values(kits) as RuntimeValue[]).flatMap((rules) =>
    (Object.values(rules.actions) as RuntimeValue[]).flatMap((action) => action.events.map((event: RuntimeValue) => event.at ?? 0))),
  ...combat.members.flatMap((member: RuntimeValue) => (Object.values(member.echoes.main.actions ?? {}) as RuntimeValue[])
    .filter(action => action.endsOnNextInput).map(action => action.timing.duration)))
  combat.maxFrames = (timeline.events.at(-1)?.[0] ?? 0) + tail + 60
  for (const member of combat.members) {
    const governed = kits[member.resonatorId].governed
    member.initialEffectGrants = (member.initialEffectGrants ?? []).filter((grant: RuntimeValue) => !governed.has(Number(grant.effect)))
  }
  const fight = createEffectState(kits, combat)
  // recorded heals refresh their equipment windows normally; a periodic heal supplies its next event and does not
  // make every on-heal buff permanent
  const effectIds = (owner: number): Map<string, number> => new Map(Object.entries(kits[owner].effects as Record<string, RuntimeValue>)
    .map(([id, effect]) => [effect.name, Number(id)]))
  const ids = Object.fromEntries(combat.members.map((member: RuntimeValue) => [member.resonatorId, effectIds(member.resonatorId)]))
  const responseKinds = (owner: number, effectId: number): string | undefined => kits[owner].sourceEffects?.[effectId]?.responseKind
  const skipped: RuntimeValue[] = []
  const events = timeline.events as RuntimeValue[]
  // the reference lists a Flare tick and its Rage component as separate rows: pair only same-frame, same-inflictor
  // rows, where the Rage row may follow the Flare damage after its stacks were cleared from held state
  const rageValues = new Map<number, number>()
  const flareTicks = new Map<string, number[]>()
  const rageTicks = new Map<string, number[]>()
  for (const [index, event] of events.entries()) {
    if (event[1] === 'status' && event[3] === 'electroRage') rageValues.set(event[2], event[4])
    if (event[1] !== 'tick') continue
    const key = `${event[0]}|${event[2]}`
    if (event[3] === 'electroFlare') flareTicks.set(key, [...flareTicks.get(key) ?? [], index])
    if (event[3] === 'electroRage') rageTicks.set(key, [...rageTicks.get(key) ?? [], event[4] ?? rageValues.get(event[2]) ?? 0])
  }
  const pairedRage = new Map<number, number>()
  for (const [key, ticks] of flareTicks) ticks.forEach((index, ordinal) => {
    const stacks = rageTicks.get(key)?.[ordinal]
    if (stacks != null) pairedRage.set(index, stacks)
  })
  // index per-cast consumption and hit-control records before replay, so later casts restore the correct local inputs
  const consumptions = new Map<string, RuntimeValue[]>()
  const hitControls = new Map<string, RuntimeValue[]>()
  const hitInflictions = new Map<string, RuntimeValue[]>()
  const parsedScalars = new Map<string, RuntimeValue>()
  for (const event of events) if (event[1] === 'hitInfliction') {
    const key = `${event[0]}|${event[2]}|${event[3]}`
    const rows = hitInflictions.get(key) ?? []
    rows.push({ hit: event[4], owner: seat(event[5]), status: event[6], stacks: event[7] })
    hitInflictions.set(key, rows)
  }
  for (const event of events) if (event[1] === 'hitControl') {
    const key = `${event[0]}|${event[2]}|${event[3]}`
    const changes = hitControls.get(key) ?? []
    const serialized: string = event[7]
    let value = parsedScalars.get(serialized)
    if (value === undefined) {
      value = JSON.parse(serialized)
      if (value === null || typeof value !== 'object') parsedScalars.set(serialized, value)
    }
    changes.push({ hit: event[4], owner: seat(event[5]), path: event[6], value })
    hitControls.set(key, changes)
  }
  for (const event of events) if (event[1] === 'consume') {
    const holder = combat.members.find((member: RuntimeValue) => ids[member.resonatorId].has(event[3]))
    if (!holder) continue
    const key = `${event[0]}|${event[2]}|${event[5]}`
    const values = consumptions.get(key) ?? []
    values.push({ owner: holder.resonatorId, effectId: ids[holder.resonatorId].get(event[3]),
      consumed: event[4], stacks: event[4] })
    consumptions.set(key, values)
  }
  // the reference reads a cast's held state at its hits, so a state its own cast spends (Unison, spent by the Unison
  // Outro) comes just ahead of the cast. the condition stays there, and `spentBy[cast index]` restores what the cast
  // spent around its own rules
  const spentBy = new Map<number, RuntimeValue[]>()
  const ownCast = (index: number): number | undefined => {
    const [frame, , slot] = events[index]
    for (let next = index + 1; next < events.length && events[next][0] === frame; next++) {
      if (events[next][1] === 'cast') return events[next][2] === slot ? next : undefined
    }
  }
  const held = (effectId: number, target: RuntimeValue): RuntimeValue => fight.effects.find((effect: RuntimeValue) =>
    effect.id === effectId && effect.target === target && effect.until > fight.frame)
  const lastCastAt = new Map<number, number>()
  const swapsAt = new Map<number, { index: number, incoming: number }>()
  const breaksAt = new Map<number, number>()
  events.forEach((event, index) => {
    if (event[1] === 'swap') swapsAt.set(event[0], { index, incoming: seat(event[2]) })
    if (event[1] === 'cast' && event[3] === '#tuneBreak' && !breaksAt.has(event[0])) breaksAt.set(event[0], index)
    if (event[1] !== 'cast' || event[3].startsWith('#')) return
    const owner = seat(event[2]), member = fight.members[owner]
    const action = member.ruleset.actions[resolveActionId(member, event[3], event[4])]
    if (action?.timing?.timeStop)
      lastCastAt.set(event[0], index)
  })
  // a folded roster can see the new Marker on the hit that caused the same-frame Tune Break: apply that grant after
  // the break, with the source indices used by editor exports
  for (const [index, event] of breaksAt.size ? withMarkerAfterBreak(events, breaksAt) : events.entries()) {
    const [frame, kind] = event
    const lastCast = lastCastAt.get(frame)
    const swap = swapsAt.get(frame)
    const waitingForStop = lastCast != null && index <= lastCast
    advanceEffectState(fight, Math.min(Math.max(frame, fight.frame), fight.frameLimit),
      (kind === 'heal' || kind === 'shield' || kind === 'hpCost') && event[3] !== 1 ? true : !waitingForStop && !swap ? false : (pending: RuntimeValue) => {
        // an observed handoff settles whether this hit pays before or after swap expiry
        if (swap && pending.onFieldAtHit != null) return pending.onFieldAtHit === swap.incoming && index <= swap.index
        return waitingForStop && pending.capturedTimingShift === true
      })
    switch (kind) {
      case 'section': fight.trace.push({ type: 'section', index: event[2], frame: fight.frame }); break
      case 'swap': playSwap(fight, seat(event[2])); break
      case 'cast': {
        const owner = seat(event[2]), member = fight.members[owner]
        if (event[3] === '#echo' && member.source.echoes.main.id == null) break
        const recordedEcho = event[3] === '#echo' && event[8] != null
        const useRecordedHits = !recordedEcho || Number(member.source.echoes.main.id) === event[8]
        const landed = !useRecordedHits || event[4] < 0 ? Infinity : event[4]
        const spent = (spentBy.get(index) ?? []).map((prior: RuntimeValue) => {
          const now = held(prior.id, prior.target)
          const restored = now ?? { ...prior, until: Infinity }
          if (!now) fight.effects.push(restored)
          const stacks = restored.stacks
          restored.stacks = prior.stacks
          return { restored, now, stacks }
        })
        // the cast trace stores consumed inputs and sparse hit controls used when building the final editor features
        const consumptionKey = `${event[0]}|${event[2]}|${event[3]}`
        // a resource-dependent cast can spend only part of its opening stacks: snapshot the live stacks before the
        // cast's own operations change them, and mark them as an observed spend separate from availability
        const recordedConsumptions = (consumptions.get(consumptionKey) ?? []).map((recorded: RuntimeValue) => ({
          ...recorded,
          observedSpend: true,
          stacks: fight.effects.find((effect: RuntimeValue) => effect.owner === recorded.owner &&
            effect.id === recorded.effectId && effect.until > fight.frame)?.stacks ?? recorded.stacks,
        }))
        const castId = resolveActionId(member, event[3], landed)
        if (castId < 0) break
        let incoming: number | undefined
        // an Outro recipient comes from the current incoming member or a later swap in this same frame
        if (member.ruleset.actions[castId]?.cast === member.ruleset.codes.cast.outro) {
          if (fight.active !== owner) incoming = fight.active
          else for (let next = index + 1; next < events.length && events[next][0] === frame; next++) {
            if (events[next][1] === 'swap') { incoming = seat(events[next][2]); break }
          }
        }
        const castTrace = playCast(fight, owner, castId, landed, event[5], index,
          useRecordedHits ? event[6] : undefined, incoming, useRecordedHits ? event[7] : undefined, hitInflictions.get(consumptionKey),
          useRecordedHits ? event[9]?.map((slot: number | null) => slot == null ? null : seat(slot)) : undefined)
        const changes = hitControls.get(consumptionKey)
        if (changes?.length) {
          castTrace.hitControls = changes
          const damageEvents = member.ruleset.actions[castId]?.events.filter((event: RuntimeValue) => event.damage) ?? []
          const targetStates: Record<string, RuntimeValue>[] = damageEvents.map(() => Object.create(null))
          for (const change of changes) {
            const target = targetStates[change.hit]
            if (target && change.path.startsWith('enemy.combat.')) target[change.path.slice('enemy.combat.'.length)] = change.value
          }
          fight.observedTargetStates ??= {}
          fight.observedTargetStates[castTrace.instance] = Object.fromEntries(damageEvents.map((event: RuntimeValue, hit: number) =>
            [event.id, targetStates[hit]]))
        }
        if (spent.length) castTrace.spentEffects = (spentBy.get(index) ?? []).map((prior: RuntimeValue, at: number) =>
          ({ owner: prior.owner, effectId: prior.id, stacks: prior.stacks,
            consumed: Math.max(0, prior.stacks - spent[at].stacks) }))
        for (const recorded of recordedConsumptions) {
          const effects = castTrace.spentEffects ??= []
          const prior = effects.find((effect: RuntimeValue) => effect.owner === recorded.owner && effect.effectId === recorded.effectId)
          if (prior) { prior.consumed = recorded.consumed; prior.observedSpend = true }
          else effects.push(recorded)
        }
        consumptions.delete(consumptionKey)
        // temporary pre-consumption stacks apply only during this cast; restore the timeline snapshot immediately
        // afterward
        for (const { restored, now, stacks } of spent) {
          if (now) now.stacks = stacks
          else fight.effects = fight.effects.filter((effect: RuntimeValue) => effect !== restored)
        }
        break
      }
      case 'state': {
        const owner = seat(event[2]), name = event[3], target = event[5]
        // a nameless state names no kit effect
        if (!name) { skipped.push(event); break }
        // a shared effect, such as a break debuff, resolves through the kit defining it
        const holder = ids[owner].has(name) ? owner : combat.members.map((member: RuntimeValue) => member.resonatorId)
          .find((id: number) => ids[id].has(name))
        if (holder == null) { skipped.push(event); break }
        const effectId = ids[holder].get(name)!
        // a reviewed native lifecycle takes precedence over an intermediate held snapshot; its original cast triggers
        // and expiry stay active
        if (kits[holder].effects[effectId]?.replayLifecycle) break
        const where = target === -1 ? 'team' : target === -2 ? 'enemy' : seat(target)
        const prior = held(effectId, where)
        const spender = prior && event[4] < prior.stacks ? ownCast(index) : undefined
        if (spender != null) spentBy.set(spender, [...(spentBy.get(spender) ?? []), { ...prior }])
        // the reference reads a state its seat's cast changed in the same frame as that cast's outcome, including
        // long casts (a field); a buff held on another seat is observed on its recipient and is not tied to the
        // source's same-frame cast, because tying it could move a later clear before intervening hits
        const cast = target >= 0 && seat(target) !== holder ? undefined : fight.members[seat(event[2])].timelineCast
        holdEffect(fight, holder, effectId, where, event[4],
          responseKinds(holder, effectId), cast?.frame === fight.frame && cast.span <= 60 ? cast : undefined)
        break
      }
      case 'status': {
        const key = event[3], path = `enemy.combat.${key}`
        // a kit that signals its own applications is their only source; a rise here would count one twice
        holdStatus(fight, seat(event[2]), key, event[4], writable.has(path) || fixedStatuses.has(key), !kits[seat(event[2])].inflicts?.has(key))
        // some status damage inputs use resonator controls, including Zani's Heliacal Ember count
        for (const member of combat.members) for (const [effectId, definition] of Object.entries(kits[member.resonatorId].effects) as [string, RuntimeValue][]) {
          if (normalizeName(definition.name ?? '') !== normalizeName(key)) continue
          if (!kits[member.resonatorId].effectControls?.[effectId]?.length) continue
          holdEffect(fight, member.resonatorId, Number(effectId), 'enemy', event[4])
        }
        break
      }
      case 'tick': if (TICKED.has(event[3])) playTick(fight, seat(event[2]), event[3], event[4], pairedRage.get(index)); break
      case 'infliction': {
        const owner = seat(event[2]), status = event[3]
        const action = event[5] == null ? undefined : resolveActionId(fight.members[owner], event[5], -1)
        playInfliction(fight, owner, status, event[4], action ?? undefined, !SHIFTING.has(status))
        break
      }
      case 'heal': case 'shield': {
        const owner = seat(event[2]), actionId = event[4] ? resolveActionId(fight.members[owner], event[4], -1) : undefined
        playSupport(fight, owner, kind, actionId, event[5] === 'self')
        break
      }
      case 'hpCost': {
        playHpCost(fight, seat(event[2]), event[4])
        break
      }
      case 'control': {
        if (event[2] === 'teamEffects.unisonBoon') fight.unisonBoon.stacks = event[3]
        if (writable.has(event[2])) fight.trace.push({ type: 'control', frame: fight.frame, path: event[2], value: event[3] })
        else skipped.push(event)
        break
      }
    }
    if (index === lastCast) advanceEffectState(fight, fight.frame)
  }
  // every hit still owed lands (the reference credits a field's ticks past its end), but the
  // rotation lasts as long as the reference's; a long field's closing marker is not a hit
  const end = Math.max(fight.frame, Math.round(timeline.seconds * 60),
    ...fight.pending.filter((pending: RuntimeValue) => pending.event?.damage).map((pending: RuntimeValue) => pending.frame))
  advanceEffectState(fight, Math.min(end, fight.frameLimit))
  return { state: fight, skipped, seconds: timeline.seconds }
}
