/*
  Author: Runor Ewhro
  description: the ruleset documents in LB_DATA under rulesets/<id>/, immutable once published.
*/

export type WeaponRole = 'signature' | 'primary' | 'alternative' | 'standard'

export interface ScenarioMember {
  slot: 0 | 1 | 2
  resonatorId: string
  // the seat's resonance mode; null when the kit has none
  mode: string | null
  // key into teammates.json (`<team>:<seat>`); null for the scored resonator
  teamSlot: string | null
  isContext: boolean
  // crit rate (points) of a teammate's echo substats converted to twice as much crit damage in this scenario; see
  // ScenariosFile
  critExcess?: number
}

export interface ScenarioDef {
  // '<ruleset>:<resonator>:<team>:<weapon>'
  id: string
  resonatorId: string
  teamId: string
  // sha-256 of the team's rotation recipe
  recipeSha256: string
  // sorted member ids joined by '-'
  teamKey: string
  teamRank: number
  // the sequence every card scores at when set, replacing its own
  contextSequence?: number
  members: ScenarioMember[]
  weapon: {
    id: string
    rank: number
    role: WeaponRole
  }
}

// a scenario id without its ruleset ('<resonator>:<team>:<weapon>'), used across rulesets by units, anchors, detail
// objects and boards
export const scenarioKey = (scenarioId: string) => scenarioId.slice(scenarioId.indexOf(':') + 1)

// a scenario key's parts
export function scenarioParts(key: string): { resonatorId: string; teamId: string; weaponId: string } {
  const [resonatorId = '', teamId = '', weaponId = ''] = key.split(':')
  return { resonatorId, teamId, weaponId }
}

const ALL_SEQUENCES = [0, 1, 2, 3, 4, 5, 6] as const

export function scenarioSequences(def: Pick<ScenarioDef, 'contextSequence'>): readonly number[] {
  return def.contextSequence == null ? ALL_SEQUENCES : [def.contextSequence]
}

// rulesets/<id>/manifest.json
export interface RulesetManifest {
  schema: 1
  id: string
  gameVer: string
  engineVer: string
  rotationVer: string
  dataMode: 'live' | 'beta'
  // the package was checked for every offline state, and its scorer always uses those anchors
  anchorPolicy?: 'offline-only'
  // LB_DATA keys, relative to rulesets/<id>/
  files: {
    // team action plans keyed by team id
    recipes: string
    // authored team seats, modes and scenario selections
    scenarios: string
    // the fixed teammate builds (scripts/leaderboard/data/teammate-builds.json)
    teammates: string
    // folder of offline anchors, in every scoring ruleset
    anchors?: string | null
    // the package's unit hashes (services/leaderboard/tools/lib/units.mjs), written with the anchors
    units?: string | null
    // snapshot of the game data the ruleset was built against
    gameData: string
    // character interpretation facts/rules and gear parameter snapshots
    interpreter: string
  }
  // every packaged file except manifest.json; SHA-256 is over its exact stored bytes
  hashes: Record<string, { sha256: string; bytes: number }>
  scenarios: ScenarioDef[]
}

// one energy regen state of a scenario and sequence: the three anchors its builds are scored against
export interface AnchorState {
  // the reference builds' final energy regen; null when energy regen is not a requirement
  er: number | null
  baseline: number
  bench: number
  perfect: number
  // false when its formula failed the engine checks, which excludes the state
  exact: boolean
}

// one echo of a benchmark card: id, set, whether it is the main echo, the primary and secondary main stats and the
// substat lines
export type BenchmarkEcho = [id: string, set: number, mainEcho: 0 | 1, primaryKey: string, primaryValue: number,
  secondaryKey: string, secondaryValue: number, substats: Record<string, number>]

// one anchor state's benchmark cards: its final energy regen (null outside need), its bench and perfect damage as in
// the anchors file, and their cards (indices into `cards`), null where a build could not be rebuilt
export type BenchmarkState = [er: number | null, bench: number, perfect: number, benchCard: number | null, perfectCard: number | null]

// benchmarks/<ruleset>/<resonator>/<team>-<weapon>.json in LB_DATA, written by scripts/anchorgen (benchmarks.ts) and
// uploaded by `lb benchmarks`: the 100% (bench) and 200% (perfect) builds of a scenario's offline anchors, as cards.
// the file is display data outside the manifest, so it can be added to a published ruleset
export interface ScenarioBenchmarksFile {
  schema: 1
  // the scenario id without its ruleset: <resonator>:<team>:<weapon>
  scenario: string
  mode: ScenarioAnchorsFile['mode']
  echoes: BenchmarkEcho[]
  // five indices into `echoes` per card
  cards: number[][]
  // per sequence, every anchor state in the anchors file's order
  sequences: Record<string, BenchmarkState[]>
}

// anchors/<resonator>/<team>-<weapon>.json, written by scripts/anchorgen
export interface ScenarioAnchorsFile {
  schema: 1
  // the scenario id without its ruleset: <resonator>:<team>:<weapon>
  scenario: string
  // need: one state per 0.4% of final energy regen in the team's range; search and none: one state
  mode: 'need' | 'search' | 'none'
  sequences: Record<string, {
    states: AnchorState[]
    // search: the minimum final energy regen of the reference builds (anchorgen `--needs`); absent in rulesets without
    // it, and for need (its lowest state) and none
    floor?: number | null
    // the in-fight energy regen from the reference build's runtime buffs, added to its character screen value (the floor,
    // or a need case's lowest state) for the in-fight requirement; absent when the case has none
    buff?: number
  }>
}
