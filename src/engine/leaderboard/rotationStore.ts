/*
  Author: Runor Ewhro
  description: stores generated rotation programs, which take most of a score's time, for reuse by every build and
               ruleset with the same key.
*/

// the key covers the scenario with the scored seat's echoes reduced to the generator's reads
//   (domain/leaderboard/programKey.ts), or the full echoes when the program copies build stats (ScenarioDef.share
//   false)
// data in the key: the scenario's units (scoreReads.ts) with the gear included above, each member's resonator forms
//   and weapon, and every shared and enemy unit as one hash, so a new or changed echo or set changes only the
//   programs that read it; without `reads`, every echo, set and shared unit
// a key that misses an input is found by the sampled regeneration (programSource.ts programCheck), which stops
//   sharing in that scenario
// the generator's code hash is from the caller: the local scorer hashes its bundle, and a deployed worker has it
//   injected. without one the package's (units.json) is used, and without either nothing is stored. a generator whose
//   check found its programs unchanged uses its predecessor's namespace (program_namespaces)
// programs read from the store are cached in the isolate (PROGRAM_CACHE_CHARS)

import type { ActionPlan } from '@/engine/rotationGen'
import type { InterpretedProgram } from '@/engine/rotationGen'
import type { CombatScenario } from '@/domain/entities/combatScenario'
import { canonicalJson, sha256Hex } from '@/domain/leaderboard/canonical'
import { programEchoKey } from '@/domain/leaderboard/programKey'
import { resonatorForms } from '@/domain/rotationActions/identities'
import type { OpenedRuleset } from './ruleset'
import { isCatalogUnit, isSharedUnit, SHARED_UNITS } from './scoreReads'

export interface RotationStore {
  get(key: string): Promise<string | null>
  put(key: string, text: string): Promise<void>
}

// a scoring context's program lookup and storage (read by programSource.ts)
export interface ProgramShelf {
  // the store key of `scenario`'s program; null without a generator hash, when nothing is stored. `reads` are the
  // scenario's units without the scored seat's echoes (scenarioReads); without them the key covers the whole catalog
  keyOf(plan: ActionPlan, scenario: CombatScenario, share: boolean, reads?: readonly string[]): Promise<string | null>
  get(key: string): Promise<InterpretedProgram | null>
  put(key: string, program: InterpretedProgram): Promise<void>
  // hits: programs read from the store; misses: keys without a stored program
  stats: { hits: number; misses: number }
}

// the key format version, incremented with every change to the key's contents, so entries of another format never
// match
const KEY_VERSION = 4

// stored program text cached in this isolate, by total characters (programs are tens of KB of JSON)
const PROGRAM_CACHE_CHARS = 24_000_000

type ScenarioMember = CombatScenario['team']['members'][number]

// the scored seat's echoes reduced to the fields the generator reads (programKey.ts)
const seatEchoKey = (seat: ScenarioMember) => programEchoKey(seat.loadout.echoes.map((echo) => echo && { id: echo.id, set: echo.set,
  mainEcho: echo.mainEcho, stats: [echo.mainStats?.primary, echo.mainStats?.secondary], substats: echo.substats }))

// the gear units of the scored seat included in the key: the reduced echoes' main and paired echo and sets, else
// every echo
function seatUnits(scenario: CombatScenario, share: boolean): string[] {
  const seat = scenario.team.members.find((member) => member.id === scenario.contextMemberId)
  if (!seat) return []
  const echoes = seat.loadout.echoes.filter((echo) => echo != null)
  if (!share) return echoes.flatMap((echo) => [`echo:${echo.id}`, ...echo.set != null ? [`set:${echo.set}`] : []])
  const key = seatEchoKey(seat)
  return [...key.main ? [`echo:${key.main.id}`] : [], ...key.pairedEcho ? [`echo:${key.pairedEcho}`] : [],
    ...key.sets.map(([set]) => `set:${set}`)]
}

// cached per isolate by store key; keys include the generator code and data, so one cache serves every ruleset
const cached = new Map<string, string>()
let cachedChars = 0

function remember(key: string, text: string): void {
  if (text.length > PROGRAM_CACHE_CHARS) return
  const old = cached.get(key)
  if (old != null) { cached.delete(key); cachedChars -= old.length }
  cached.set(key, text)
  cachedChars += text.length
  for (const [oldest, value] of cached) {
    if (cachedChars <= PROGRAM_CACHE_CHARS) break
    cached.delete(oldest)
    cachedChars -= value.length
  }
}

function recall(key: string): string | null {
  const text = cached.get(key)
  if (text == null) return null
  cached.delete(key)
  cached.set(key, text)
  return text
}

// the scenario in key form: the scored seat's echoes reduced to the generator's reads, without the id, which contains
// the ruleset's and is not read by the generator; unshared scenarios are unchanged
function keyedScenario(scenario: CombatScenario, share: boolean) {
  if (!share) return scenario
  return { ...scenario, id: null, team: { members: scenario.team.members.map((member) => member.id !== scenario.contextMemberId ? member
    : { ...member, loadout: { ...member.loadout, echoes: seatEchoKey(member) } }) } }
}

// the program cache over `store`. `running` is the running generator's code hash (fingerprint.mjs
// generatorBundleHash), with the package's hash as its default. `namespaces` maps a generator hash to the hash its
// programs are stored under (program_namespaces)
export function programShelf(store: RotationStore, ruleset: OpenedRuleset, running: string | null,
  namespaces?: ReadonlyMap<string, string>): ProgramShelf {
  const stats = { hits: 0, misses: 0 }
  // hash the plan once per object, with or without the catalog (keys without reads), because it is shared by every
  // build of a scenario and is the largest part of a key
  const heads = { catalog: new WeakMap<ActionPlan, Promise<string>>(), reads: new WeakMap<ActionPlan, Promise<string>>() }
  // the part of every key a ruleset shares: the generator's code, the catalog units and the shared units
  let base: Promise<{ code: string; catalog: Promise<string>; shared: Promise<string>; units: ReadonlyMap<string, string> } | null> | null = null
  const baseKey = () => base ??= (async () => {
    const [units, packaged] = await Promise.all([ruleset.units(), running ? null : ruleset.generatorSha()])
    const generator = running ?? packaged
    if (!units || !generator) return null
    const code = namespaces?.get(generator) ?? generator
    let catalog: Promise<string> | null = null
    let shared: Promise<string> | null = null
    return {
      code, units,
      get catalog() { return catalog ??= sha256Hex(canonicalJson([...units].filter(([unit]) => isCatalogUnit(unit)).sort())) },
      get shared() { return shared ??= sha256Hex(canonicalJson([...units].filter(([unit]) => isSharedUnit(unit)).sort())) },
    }
  })()

  return {
    stats,
    async keyOf(plan, scenario, share, reads) {
      const shared = await baseKey()
      if (!shared) return null
      const members = scenario.team.members.flatMap((member) => [
        ...resonatorForms(member.resonatorId).map((form) => `resonator:${form}`), `weapon:${member.loadout.weapon.id}`])
      const named = reads ? [...members, ...reads, ...seatUnits(scenario, share)] : members
      const data = await Promise.all([...new Set(named)].sort().map(async (unit) =>
        [unit, unit === SHARED_UNITS ? await shared.shared : shared.units.get(unit) ?? null]))
      const byPlan = reads ? heads.reads : heads.catalog
      let head = byPlan.get(plan)
      if (!head) byPlan.set(plan, head = (async () => sha256Hex(canonicalJson(reads ? { v: KEY_VERSION, code: shared.code, plan }
        : { v: KEY_VERSION, code: shared.code, catalog: await shared.catalog, plan })))())
      const keyed = keyedScenario(scenario, share)
      return sha256Hex(canonicalJson({ head: await head, data, scenario: keyed }))
    },
    async get(key) {
      const text = recall(key) ?? await store.get(key)
      if (text == null) { stats.misses += 1; return null }
      remember(key, text)
      stats.hits += 1
      return JSON.parse(text) as InterpretedProgram
    },
    async put(key, program) {
      const text = JSON.stringify(program)
      remember(key, text)
      await store.put(key, text)
    },
  }
}
