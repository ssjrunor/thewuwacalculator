/*
  Author: Runor Ewhro
  description: board inputs, results and outbox ops, all structured-clone-safe data for Durable Object RPC.
*/


// a build's state code on its board (buildRecord returns it); every stored build is active and ranked as itself
export const BUILD_STATE = { active: 0, deleted: 2, hidden: 3 } as const

export type Lane = 'interactive' | 'bulk'

// off-board weapon id to the board weapons it ranks on (leaderboard/board/weaponMatch.ts); weapons without a match are omitted
export type WeaponMatch = Record<string, number[]>

// player fields a board stores; D1 stores the player, and `ver` orders the copies
export interface PlayerFacts {
  uid: number
  name: string | null
  // the uid's server digit (5-9), or null
  region: number | null
  hideUid: boolean
  // anonymous: shown as anon, region only
  masked: boolean
  // banned: none of their builds is listed
  unlisted: boolean
  ver: number
}

// one scenario of a resonator on a ruleset, with its catalog cell number
export interface CellDef {
  cell: number
  // the scenario id without its ruleset prefix: '<resonator>:<team>:<weapon>'
  key: string
  teamId: string
  teamKey: string
  teamRank: number
  weaponId: number
  weaponRank: number
  weaponRole: string
  members: string[]
  // whether a rollout may offer this cell's old score: true unless its sample check found a difference, or 'program'
  // when only builds with an unchanged program matched
  reuse?: boolean | 'program'
}

export interface RulesetInstall {
  rs: number
  id: string
  cells: CellDef[]
  // for a rollout: the ruleset whose scores are offered to the scorer for reuse (leaderboard/scorer/reuse.ts), or none
  reuseFrom?: number | null
  // off-board build weapons to the board weapons they rank on (weaponMatch.ts); absent when the catalog was not read
  weaponMatch?: WeaponMatch | null
}

// a build's score on a rollout's source ruleset, offered to the scorer to reuse
export interface OldCell {
  // the scenario key ('<resonator>:<team>:<weapon>'), the same on both rulesets
  key: string
  status: 'ok' | 'unsupported'
  score: number | null
  damage: number | null
  dpr: number | null
  flags: number
  reason: string | null
  // reused only when the build's program is unchanged (CellDef.reuse 'program')
  stats: Uint8Array | null
  // reused only where the build's program is unchanged (CellDef.reuse 'program')
  program?: true
}

// a fan-out order with old scores the scorer may reuse
export interface ReuseOffer {
  from: number
  fromId: string
  // the ruleset whose detail object has the old job's detail: fromId, or the earlier ruleset it was reused from
  detailId: string
  old: OldCell[]
}

// a scoring order from the board for these cells of this build on this ruleset
export interface JobOrder {
  rs: number
  rulesetId: string
  local: number
  gen: number
  lane: Lane
  cells: Array<{ cell: number; key: string }>
  // for a rollout's fan-out: old scores the scorer may reuse
  reuse?: ReuseOffer
}

// one group message's worth of staged bulk work: builds sharing a scenario cell and a program key
export interface GroupOrder {
  rs: number
  rulesetId: string
  cell: number
  key: string
  // cs: whether the scorer also measures the build's own stats (the live ruleset's first cell of the job)
  builds: Array<{ local: number; gen: number; cs: boolean }>
}

// job cells that a reuse message returned to the board for group scoring
export interface RescoreRequest {
  rs: number
  local: number
  gen: number
  cells: number[]
}

export interface PlaceInput {
  uid: number
  player: PlayerFacts
  // the submission's id in the registry, for status and history
  card: string
  // the packed snapshot (leaderboard/shared/snapshotPack.ts)
  snap: Uint8Array
  // hex sha256 of the snapshot's scoring fields (ingest.ts snapshotHash)
  snapHash: string
  seq: number
  drawnAt: number
  // the submitter proved control of this uid
  owner: boolean
  // kuro served the card's image
  verified: boolean
  now: number
}

export interface Placement {
  local: number
  // whether the build is stored
  active: boolean
  // whether the build was already stored (store.ts scoredKey)
  repeated: boolean
}

export interface PlaceResult {
  placement: Placement
  // scoring orders to send
  jobs: JobOrder[]
}

type CellStatus = 'ok' | 'unsupported' | 'error'

// one scored cell, in the form the scorer reports it
export interface CellResult {
  rs: number
  local: number
  gen: number
  cell: number
  status: CellStatus
  score: number | null
  damage: number | null
  dpr: number | null
  flags: number
  reason: string | null
  // the scenario weapon's id and the scored seat's stats with it (packed, leaderboard/shared/statsPack.ts)
  weapon: number
  stats: Uint8Array | null
  // the build's own stats, sent with its first result
  cardStats?: Uint8Array | null
  // the cell's detail, as json text: contribution, seat, anchors, deps, program (detail.ts)
  detail: string | null
  // set when a rollout reused every cell of the job, which then has no detail and reads this ruleset's object
  detailFrom?: string
  timing?: CellTiming
}

export interface CellTiming {
  lane: Lane
  runner: string
  ms: number
  wallMs: number | null
  stages: string | null
  anchorSource: string | null
}

export type RecordAck = 'counted' | 'upgraded' | 'kept' | 'stale'

export interface RecordResult {
  acks: RecordAck[]
  // jobs finished in this call, whose detail objects are to be written
  finished: Array<{ rs: number; local: number; gen: number }>
}

// a board's first row in D1's boards index (`boards.head`): a page row with base64 packed stats
export type HeadRow = Omit<PageRow, 'stats'> & { stats: string | null }

// how long D1 stores an upload for the activity feed
export const UPLOADS_KEPT_MS = 90 * 86_400_000

// a board's change for D1, applied once and in order (src/leaderboard/db/projections.ts)
export type OutboxOp =
  // `standing` counts verified builds; `kept` counts every stored build, when some are unverified
  | { op: 'player_board'; uid: number; standing: number; kept?: number; active: number | null; listed: number | null; listedAt: number | null; seq: number | null }
  | { op: 'upload'; gbid: number; uid: number; at: number; shown: boolean }
  // the board's copy of a player, sent by a resend: D1 stores it when the player is missing there or older by ver.
  // `at` is the player's newest build on the board
  | { op: 'player'; uid: number; name: string | null; hideUid: boolean; masked: boolean; ver: number; at: number }
  // rewrites the activity row of a shown upload whose scoring started or ended
  | { op: 'upload_changed'; gbid: number }
  | { op: 'board'; rulesetId: string; total: number; top: number[]; topQ: number | null; head: HeadRow | null; at: number }
  | { op: 'notify'; kind: 'dethroned' | 'scored'; uid: number; subject: number; build: number; actorUid: number | null
      data: Record<string, unknown>; at: number }
  // whether the build is waiting for staff verification
  | { op: 'unverified'; gbid: number; uid: number; at: number; waiting: boolean }
  | { op: 'build_gone'; gbid: number }

// one seeded build (test data, leaderboard/features/devdata/seed.ts), at a local in its batch's range
export interface SeedBuild {
  local: number
  uid: number
  seq: number
  card: string
  snap: Uint8Array
  snapHash: string
  drawnAt: number
  at: number
  // written mode on the live ruleset: every cell's modelled score by scenario key; null when the scorer scores it
  scores: Array<{ key: string; score: number; damage: number; dpr: number }> | null
  // the best cell's stats with its weapon (packed, leaderboard/shared/statsPack.ts), or null
  stats: Uint8Array | null
}

export interface SeedInput {
  // the batch's locals, one per build
  range: [number, number]
  players: PlayerFacts[]
  builds: SeedBuild[]
  now: number
}

// D1 rows of a seeded chunk, written by the seed route, because batches of millions overload the outbox
export interface SeedPlaced {
  inserted: number
  players: Array<Omit<Extract<OutboxOp, { op: 'player_board' }>, 'op'>>
  uploads: Array<Omit<Extract<OutboxOp, { op: 'upload' }>, 'op'>>
  // scoring orders to send (builds without scores)
  orders: JobOrder[]
}

export interface SeedPurged {
  builds: number
  players: number
  // builds of the range whose detail objects are in R2, by ruleset id
  detail: Array<{ rulesetId: string; local: number }>
}

// reads: a board's responses

// a seq and server filter on a board's entries
export interface SrFilter {
  seq: number | null
  region: number | null
}

export interface FacetPick {
  // a team key; any weapon when weapon is null
  team: string | null
  weapon: number | null
}

export interface PageRow {
  rank: number
  local: number
  // the build's resonator as read (a rover's gender form)
  formId: string
  uid: number
  name: string | null
  region: number | null
  hideUid: boolean
  masked: boolean
  seq: number
  score: number
  damage: number | null
  dpr: number | null
  drawnAt: number
  // the cell the row is listed by
  cell: number
  weapon: number
  // packed stats (leaderboard/shared/statsPack.ts) in the cell's weapon; the build's own stats until the cell is scored with stats
  stats: Uint8Array | null
  sets: Array<{ id: number; pieces: number }>
}

export interface Page {
  rulesetId: string
  total: number
  offset: number
  rows: PageRow[]
}

// an Energy Regen range in bands (store.erBand): at least lo, under hi
export interface ErRange { lo: number; hi: number }

// the position an Energy Regen page continues from: the last entry it read, and the number of the range's rows before
// it
export interface ErCursor { ns: number; build: number; before: number }

export interface ErPage extends Page {
  // the next page's cursor, null at the end of the board
  next: ErCursor | null
  // the last rank (under the seq/server filter) the page read
  searched: number
}

export interface Counts {
  rulesetId: string
  total: number
  teams: Record<string, number>
  weapons: Record<string, number>
}

export interface Standing {
  local: number
  uid: number
  state: 'active' | 'deleted' | 'hidden'
  ownerHidden: boolean
  // whether kuro served the card's image or staff verified it; an unverified build has no rank, and only its owner and
  // staff can open it
  verified: boolean
  seq: number
  drawnAt: number
  createdAt: number
  // the live job's state: scoring, scored or failed; null without a live ruleset or a job on it
  scoring: 'scoring' | 'scored' | 'failed' | null
  // the best cell and its score on the live ruleset
  bestCell: number | null
  score: number | null
  // place on the live board, for a listed build
  rank: number | null
  // an unverified build's place on the live board if it were verified
  wouldRank: number | null
  total: number
}

// a build as a row outside its board (profile, feed): its live-ruleset standing, the cell of its score, and the row's
// display fields
export interface RowView {
  local: number
  // the build's resonator as read (a rover's gender form)
  formId: string
  uid: number
  state: Standing['state']
  ownerHidden: boolean
  verified: boolean
  // whether the live ruleset is scoring it
  scoring: boolean
  rank: number | null
  // as Standing.wouldRank
  wouldRank: number | null
  total: number
  // a listed build's board score, or an unlisted build's own best on the live ruleset
  score: number | null
  damage: number | null
  dpr: number | null
  seq: number
  drawnAt: number
  submittedAt: number
  rulesetId: string | null
  // the ruleset of this build's detail object: the live one, or an earlier one when a rollout reused every cell
  detailId: string | null
  // the scenario key ('<resonator>:<team>:<weapon>') of the score
  cellKey: string | null
  // the weapon the build was read with
  weaponId: string | null
  // packed stats in the scored cell's weapon; the build's own stats until a cell scores
  stats: Uint8Array | null
  sets: Array<{ id: number; pieces: number }>
  // live score of the player's previous upload on this board; a verified build is compared with verified ones
  previousScore: number | null
}

export interface CellView {
  cell: number
  key: string
  status: 'ok' | 'unsupported' | 'error'
  reason: string | null
  score: number | null
  damage: number | null
  dpr: number | null
  flags: number
  rank: number | null
  total: number | null
}

// a build page's board data: its row, its snapshot, every live-ruleset cell with its rank, and its stats in each
// scored weapon
export interface BuildView {
  row: RowView
  card: string
  snap: Uint8Array
  cardStats: Uint8Array | null
  scoringStatus: 'scoring' | 'scored' | 'insufficient_data'
  cells: CellView[]
  statsByWeapon: Record<string, Uint8Array>
}
