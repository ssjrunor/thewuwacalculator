/*
  Author: Runor Ewhro
  description: defines the immutable scoring files published under rulesets/<id>/ in LB_DATA.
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
  // convert each point of a teammate's Echo Crit Rate to two points of Crit DMG for this scenario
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
  // fixed sequence for scoring all cards
  contextSequence?: number
  members: ScenarioMember[]
  weapon: {
    id: string
    rank: number
    role: WeaponRole
  }
}

// scenario ID shared across rulesets in the form <resonator>:<team>:<weapon>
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
    // the package's unit hashes (services/app/tools/lib/units.mjs), written with the anchors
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

// three scoring anchors for a scenario, sequence and Energy Regen state
export interface AnchorState {
  // the reference builds' final energy regen; null when energy regen is not a requirement
  er: number | null
  baseline: number
  bench: number
  perfect: number
  // false when its formula failed the engine checks, which excludes the state
  exact: boolean
}

// benchmark Echo ID, set, main slot flag, main stats and substats
export type BenchmarkEcho = [id: string, set: number, mainEcho: 0 | 1, primaryKey: string, primaryValue: number,
  secondaryKey: string, secondaryValue: number, substats: Record<string, number>]

// damage and card indices for both benchmarks by Energy Regen state, with null for unavailable cards
export type BenchmarkState = [er: number | null, bench: number, perfect: number, benchCard: number | null, perfectCard: number | null]

// store 100% and 200% benchmark cards outside the manifest under
// benchmarks/<ruleset>/<resonator>/<team>-<weapon>.json in LB_DATA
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
    // minimum final Energy Regen for search reference builds from the --needs option
    floor?: number | null
    // add runtime buffs to the reference build's Energy Regen to calculate its combat requirement
    buff?: number
  }>
}
