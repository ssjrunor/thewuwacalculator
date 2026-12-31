/*
  Author: Runor Ewhro
  description: defines the request and response types for the leaderboard API under /api/lb.
*/

import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import type { BuildReadResult } from '@/domain/leaderboard/read'
import type { CardDoc, CardStyle } from '@/domain/leaderboard/documents'
import type { ProfileDoc } from '@/domain/app/profile'
import type { ApiError, PlayerRef, RowLook, Sanction } from '@/domain/app/api'
import type { WeaponRole } from '@/domain/leaderboard/ruleset'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { SkillTypeKey } from '@/domain/entities/stats'
import { canonicalResonatorId } from '@/domain/leaderboard/identity'

// submissions

export interface SubmitBuildRequest {
  // Kuro URL, Discord proxy URL or card filename for POST /cards/image?name=<file name> with the x-turnstile-token
  // header
  input: string
  // the bot check's token; staff who moderate submissions (permission lb.cards.moderate) send none
  turnstileToken?: string
}

// several builds in one submit (POST /cards/batch), with one bot check for all of them
export interface SubmitBuildsRequest {
  // up to MAX_BUILDS_PER_SUBMIT unique SubmitBuildRequest.input values
  inputs: string[]
  // as SubmitCardRequest.turnstileToken
  turnstileToken?: string
}

// enable both the upload controls and POST /cards/image unless CARD_UPLOADS_OPEN overrides the default
export const CARD_UPLOADS_OPEN: boolean = false

// links per submission; each counts against the per-minute submit limit
export const MAX_BUILDS_PER_SUBMIT = 10

// one input's outcome, in request order, independent of the others
export type SubmitBuildResult = { input: string } & ({ ok: true; card: SubmitBuildResponse } | { ok: false; error: ApiError['error'] })

export interface SubmitBuildsResponse {
  results: SubmitBuildResult[]
}

// unique links and card filenames separated by commas or whitespace
export function splitCardInputs(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))]
}

// a submission's public status, returned by GET /cards/:id
export interface SubmitBuildResponse extends SubmissionStatusResponse {
  // existing submission with its current status
  duplicate: boolean
}

export type SubmissionStatus = 'pending' | 'reading' | 'scoring' | 'scored' | 'insufficient_data' | 'rejected'

export interface SubmissionStatusResponse {
  cardId: string
  status: SubmissionStatus
  rejectReason?: ApiError['error']['code']
  buildId?: string
  // resonator identified from the card, including the Rover gender variant
  resonatorId?: string
  // false when the build is off the boards (deleted, or hidden by staff)
  active?: boolean
  // false for a build read from an unverified uploaded image, which stays private
  verified?: boolean
}

// auth (fresh card login)

export interface CardLoginRequest {
  // as SubmitCardRequest.input
  input: string
  turnstileToken: string
}

// change build visibility as the owner through PATCH /builds/:id
export interface BuildHiddenRequest {
  hidden: boolean
}

// boards

export interface BoardQuery {
  resonatorId: string
  // team_key; any weapon when weapon is omitted
  team?: string
  weapon?: string
  sequence?: number
  // the uid's first digit, which the app maps to a server name
  region?: string
  // the rank offset to start at (0 is #1); pages with an Energy Regen range use `after`
  offset?: number
  limit?: number
  // optional Energy Regen bounds in multiples of ER_STEP, inclusive at erMin and exclusive at erMax
  erMin?: number
  erMax?: number
  // next cursor from the preceding page of Energy Regen results
  after?: string
}

// Energy Regen interval in percentage points
export const ER_STEP = 5

export interface BoardRow {
  rank: number
  buildId: string
  // the build's resonator as read: a rover has its gender form, while the board's id covers both
  formId: string
  // masked when the player hides their uid
  uid: string | null
  name: string | null
  // the uid's first digit, which the app maps to a server name
  region: string | null
  // the player shows as Anonymous: the region alone, with no uid, name or profile link
  anonymous?: boolean
  sequence: number
  score: number
  damage: number
  // first Kuro card generation time for the build
  drawnAt: number
  scenario: ScenarioSummary
  // the build's stats in the scenario its row ranks by; null until scored
  stats: BuildStats | null
  // the build's echo sets, most pieces first
  sets: SetPieces[]
  // selected resonator's damage per loop averaged over its passes, or null until scored
  dpr: number | null
  // profile accent or banner when configured
  look?: RowLook | null
  // optional account slug for /leaderboard/p/<slug>
  slug?: string
}

// one Sonata set on a build, with its number of distinct Echo identities
export interface SetPieces {
  id: number
  pieces: number
}

export interface BoardResponse {
  rulesetId: string
  total: number
  // number of preceding rows within the selected range
  offset: number
  rows: BoardRow[]
  // pass the cursor to BoardQuery.after even for short pages because the read limit may apply first
  next?: string | null
  // last rank scanned for the Energy Regen range
  searched?: number
}

// build counts by team and weapon for the selected sequence and server
export interface BoardCountsResponse {
  rulesetId: string
  total: number
  // by team key
  teams: Record<string, number>
  // by weapon id
  weapons: Record<string, number>
}

// team input and damage breakdown for one scored scenario
export interface CellDetailResponse {
  scenarioId: string
  contribution: ScoredContribution | null
  input: ScenarioInput | null
  anchors: { baselineDamage: number; benchDamage: number; perfectDamage: number } | null
  programSha256: string | null
}

// benchmark stats, personal damage and team damage per rotation loop
export interface CellBenchmark {
  stats: BuildStats
  dpr: number
  team: number | null
}

// a benchmark card in the build comparison: the echoes it wears, and its scores, null where it did not score
export interface CompareCard {
  echoes: BuildSnapshot['echoes']
  stats: BuildStats | null
  dpr: number | null
  team: number | null
}

// the build comparison for one scenario: the 100% and 200% cards with their echoes, and the 0% build (no echoes)
export interface CellCompareResponse {
  scenarioId: string
  // team damage per loop for the scored build
  team: number | null
  energyRegen: CellBenchmarksResponse['energyRegen']
  // the scenario with no echoes; null where it does not score
  baseline: CellBenchmark | null
  bench: CompareCard | null
  perfect: CompareCard | null
}

// 100% and 200% benchmark builds for the scored build's anchor state
export interface CellBenchmarksResponse {
  scenarioId: string
  // team damage per loop for the scored build
  team: number | null
  // scored, minimum and maximum Energy Regen states, or null without a requirement
  energyRegen: { at: number; low: number; high: number } | null
  // null where the ruleset has no benchmark builds for the state
  bench: CellBenchmark | null
  perfect: CellBenchmark | null
}

// build detail

export interface ScenarioSummary {
  id: string
  // scored resonator ID
  resonatorId: string
  teamKey: string
  teamRank: number
  members: string[]
  weaponId: string
  weaponRole: WeaponRole
}

export interface ScenarioCell {
  scenario: ScenarioSummary
  status: 'ok' | 'unsupported' | 'error'
  // reason for a missing score
  reason: string | null
  score: number | null
  damage: number | null
  // scored resonator's damage per rotation
  dpr: number | null
  // team total from the rotation editor or damage per pass after Energy Regen repair, absent until the breakdown is
  // stored
  teamDpr?: number | null
  // rank on that scenario's board
  rank: number | null
  // builds scored on that scenario's board
  total: number | null
}

export interface ScoredContribution {
  // average each loop over its passes and include personal Tune Break damage when team.total is present
  damage: number
  features: Array<{
    resonatorId: string; skillId: string; label: string; tab: string; skillType: SkillTypeKey[]
    damage: number; weightedDamage: number; sharePct: number
  }>
  // the whole team's results in the run; absent when the score has no team ledger
  team?: TeamLedger
}

// use the editor total or sum personal and teammate damage, returning null without a breakdown
export function teamDamageOf(dpr: number | null, resonatorId: string, team: TeamLedger | null | undefined): number | null {
  if (team?.total != null) return team.total
  if (dpr == null || !team?.members.length) return null
  // a rover's ledger entry has the build's form, while the scenario uses the male one
  const own = canonicalResonatorId(resonatorId)
  return dpr + team.members.reduce((sum, member) => canonicalResonatorId(member.resonatorId) === own ? sum : sum + member.damage, 0)
}

// four passes per loop from packSections in rotationGen/editorProgram.ts, including the opener
export const ROTATION_PASSES = 4

// use damage per pass after Energy Regen repair because the breakdown describes the submitted Echoes
export function scoredTeamDamage(cell: { damage: number | null; dpr: number | null }, resonatorId: string,
  team: TeamLedger | null | undefined, repaired: boolean): number | null {
  if (repaired && cell.damage != null) return cell.damage / ROTATION_PASSES
  return teamDamageOf(cell.dpr, resonatorId, team)
}

// damage by member and teammate effects on the scored resonator
export interface TeamLedger {
  // team damage averaged over the passes of each loop, including Tune Break
  total?: number
  // unrounded member damage per loop, or rounded damage excluding Tune Break when total is absent
  members: Array<{ resonatorId: string; damage: number }>
  buffs: TeamBuff[]
}

export interface TeamBuff {
  // teammate who applied the effect
  from: string
  // source of the effect in the teammate's kit, weapon, main Echo or Echo set
  source: { type: string; id: string }
  // in-game effect name
  name: string
  // effect category such as Outro Skill or Weapon
  kind: string
  // stat labels and values applied to the scored resonator
  effects: Array<{ text: string; value: string }>
  // percentage of personal damage dealt during the effect
  covers: number
}

export interface BuildDetailResponse {
  scoringStatus: 'scoring' | 'scored' | 'insufficient_data'
  rulesetId: string
  buildId: string
  uid: string | null
  name: string | null
  // omit the UID, name and profile from anonymous rows and snapshots
  anonymous?: boolean
  // optional profile slug for linked accounts
  slug?: string
  // restrict unverified uploads to staff and the owner until confirmation by staff or a Kuro link
  verified: boolean
  submittedAt: number
  // first Kuro card generation time for the build
  drawnAt: number
  snapshot: BuildSnapshot
  // the board's ranking cell for the build, or the build's best one off the board; null before any score
  best: ScenarioCell | null
  cells: ScenarioCell[]
  // the build's stats in its best scenario, or the submitted build's own (its weapon, no teammates) before a score
  stats: BuildStats | null
  // the exact input behind the best scenario; absent on stored scores without one
  scoredInput?: ScenarioInput | null
  // the best cell's damage split; any other cell's is at GET /builds/:id/cells/:scenarioId
  bestContribution?: ScoredContribution | null
  // the owner's showcase card for this build, without unapproved images
  card: CardDoc | null
}

// build stats

// a build's stats as shown in the showcase card's build column: the scored seat at level 90 with the scenario's
// weapon, before team and rotation buffs
export interface BuildStats {
  atk: number
  hp: number
  def: number
  energyRegen: number
  critRate: number
  critDmg: number
  // the resonator's own attribute DMG bonus
  attributeBonus: number
  basicAttack: number
  heavyAttack: number
  resonanceSkill: number
  resonanceLiberation: number
  // 2 x crit rate + crit dmg over the five echoes, main stats included
  critValue: number
  // the crit value the app grades: minus 44 per four-cost echo (two at most), over five echoes; absent on stats
  // scored without it
  critGrade?: number
}

export type BuildStatKey = keyof BuildStats

// one stat across a board: the median build's value and the top 1% threshold
export interface StatSpread {
  median: number
  top1: number
}

export interface BoardStatsResponse {
  rulesetId: string
  resonatorId: string
  total: number
  // sample up to 480 evenly spaced ranks in descending score order
  field: number[]
}

// best listed build for a pinned player
export interface BoardPinRow {
  rank: number
  buildId: string
  formId: string
  // masked when the player hides their uid
  uid: string | null
  name: string | null
  region: string | null
  score: number
  look?: RowLook | null
  // optional account slug for /leaderboard/p/<slug>
  slug?: string
}

// pinned players with a listed build on the board, highest rank first
export interface BoardPinsResponse {
  rows: BoardPinRow[]
}

// gear and stats for the selected team, weapon, server and sequence
export interface BoardSampleResponse {
  rulesetId: string
  resonatorId: string
  // the number of builds in that list
  total: number
  // up to 240 of them evenly spaced by rank, best first
  sample: BoardStatSample
}

// the stats in a board sample
export type SampledStat = 'atk' | 'hp' | 'def' | 'energyRegen' | 'critRate' | 'critDmg' | 'attributeBonus' | 'basicAttack' | 'heavyAttack'
  | 'resonanceSkill' | 'resonanceLiberation'

export interface BoardStatSample {
  // each sampled build's position on the board, best first, with 0 the top
  at: number[]
  // the sampled builds' stats in the same order, one list per stat
  stats: Record<SampledStat, number[]>
}

// boards index

export interface BoardSummary {
  resonatorId: string
  total: number
  topScore: number
  topBuildId: string
  // when a board entry was last written
  updatedAt: number
  // the board's #1 build as its row; null if it could not be read
  top: BoardRow | null
}

export interface BoardsResponse {
  rulesetId: string
  boards: BoardSummary[]
  // number of uids in the profiles index; absent when the service has no index
  profiles?: number
}

// profiles index

// profile sort keys for submission date, profile age, build count and in-game name
export type ProfileSort = 'upload' | 'age' | 'builds' | 'name'

// one page of public profile UIDs from GET /profiles
export interface ProfilesQuery {
  sort?: ProfileSort
  // reverse the default order of newest upload, oldest profile, most builds or alphabetical name
  reverse?: boolean
  // first digit of a visible UID for server filtering
  region?: string
  // part of an in-game or display name, or the start of a uid
  q?: string
  offset?: number
  limit?: number
}

// one uid in the profiles index: its name, server and counts, with its account's look
export interface ProfileListRow {
  // null when the player hides their uid, who is then referenced by buildId
  uid: string | null
  // one of the uid's listed builds
  buildId: string
  // the in-game name read with the uid's latest build
  name: string | null
  // the uid's first digit; null with a hidden uid
  region: string | null
  // stored builds across every board
  builds: number
  // resonators of the uid's newest listed builds, up to three
  resonators: string[]
  firstSeenAt: number
  lastSeenAt: number
  // approved profile images and settings for a linked account
  look: RowLook | null
  // optional account slug for /leaderboard/p/<slug>
  slug?: string
  bio: string | null
}

export interface ProfilesResponse {
  // uids matching the query
  total: number
  offset: number
  rows: ProfileListRow[]
}

// players

// one build a player submitted, ranked as itself once scored
export interface PlayerBuild {
  buildId: string
  resonatorId: string
  // the build's resonator as read: a rover has its gender form, while the board's id covers both
  formId: string
  // scoring in progress for the current ruleset
  scoring: boolean
  // the board rank; null when unranked (scoring, unverified, or no verified team can score it)
  rank: number | null
  // a scored unverified build's place on the board if it were verified, excluded from `total`
  wouldRank?: number
  // the board's size
  total: number
  // board score or null without a score on the current ruleset
  score: number | null
  damage: number | null
  sequence: number
  // as BuildDetailResponse.verified
  verified: boolean
  drawnAt: number
  submittedAt: number
  // the scenario of the score; null without one
  scenario: ScenarioSummary | null
  // submitted weapon for builds without a scenario
  weaponId: string | null
  // scenario stats or the submitted build's solo stats when unscored
  stats: BuildStats | null
  sets: SetPieces[]
  // hidden build visible on the owner's profile
  hidden?: boolean
  // selected resonator's damage per loop averaged over its passes, or null until scored
  dpr: number | null
}

export interface PlayerProfileResponse {
  rulesetId: string
  // null when the player hides their uid
  uid: string | null
  name: string | null
  region: string | null
  // anonymous profile visible to the owner alone
  anonymous?: boolean
  // the first time the profile's entry uid was read with a build
  firstSeenAt?: number
  // every stored build, ranked or not
  builds: PlayerBuild[]
  // public profile document with approved images
  profile: ProfileDoc | null
  // the builds the profile features, in order (the featured document)
  featured: string[]
  // whether the account is an angel's, with the premium look
  angel?: true
  // the account's slug, when the profile is an account's: its address is /leaderboard/p/<slug>
  slug?: string
}

// activity

export interface ActivityRow {
  buildId: string
  resonatorId: string
  // the build's resonator as read: a rover has its gender form, while the board's id covers both
  formId: string
  uid: string | null
  name: string | null
  region: string | null
  anonymous?: boolean
  // scoring in progress for the current ruleset
  scoring: boolean
  // the board rank of a scored build; null otherwise
  rank: number | null
  // the board's size
  total: number
  // board score or null without a score on the current ruleset
  score: number | null
  damage: number | null
  sequence: number
  // the scenario of the score; null without one
  scenario: ScenarioSummary | null
  // scenario stats or the submitted build's solo stats when unscored
  stats: BuildStats | null
  // submitted weapon for builds without a scenario
  weaponId: string | null
  sets: SetPieces[]
  // selected resonator's damage per loop averaged over its passes, or null until scored
  dpr: number | null
  // preceding board score or null for a first entry
  previousScore: number | null
  // the player's look when their profile is tuned; null or absent for a plain one
  look?: RowLook | null
  // optional account slug for /leaderboard/p/<slug>
  slug?: string
  // when the build was uploaded
  at: number
}

// uploads in one quarter hour
export interface ActivitySlot {
  // the quarter hour's start
  at: number
  entries: number
  // uploads at #1 on their board
  tops: number
}

export interface ActivityResponse {
  rulesetId: string
  rows: ActivityRow[]
  // upload counts for nonempty 15-minute intervals over 16 days, with recent entries in rows
  slots: ActivitySlot[]
  // counts of ranked and remaining stored builds
  builds: { ranked: number; unranked: number }
  // every upload since `from` (the request's, clamped to the span) per board
  boards: { from: number; counts: Array<{ resonatorId: string; entries: number }> }
}

// one page of uploads filtered on the server (GET /activity/rows), over every recent upload
export interface ActivityRowsQuery {
  // a window of upload times, start inclusive, end exclusive
  start?: number
  end?: number
  // rank cutoff for first place or the top ten
  rank?: 1 | 10
  // uploads for the session's UIDs
  mine?: boolean
  // uploads matching pinned boards, visible UIDs or owners of pinned builds
  boards?: string[]
  uids?: string[]
  builds?: string[]
  // a search: player names containing it, or uploads on these boards
  q?: string
  qBoards?: string[]
  // the previous page's `next`
  cursor?: string
  limit?: number
}

export interface ActivityRowsResponse {
  rulesetId: string
  rows: ActivityRow[]
  // next cursor or null at the end of the matching uploads
  next: string | null
}

// rulesets

export interface LiveRulesetResponse {
  rulesetId: string
  gameVer: string
  liveAt: number | null
  scenarios: ScenarioSummary[]
  // the Endstate Matrix enhancements the ruleset scores with, by resonator id; a resonator absent here has none.
  // matrixSeats (matrix.ts) resolves them onto a scenario's members
  matrix: Record<string, MatrixSummary>
}

// one resonator's Endstate Matrix enhancement. scenarios turn it on for every seat; the build card leaves it out
export interface MatrixSummary {
  // the game's own text for the enhancement
  description: string
  // the resonator deals this percent more total DMG: its own damage only, as a separate multiplier
  totalDmg: number
  // after the resonator casts Resonance Liberation, every team member gains this DMG Bonus for `seconds`
  liberation: {
    seconds: number
    dmgBonus: number
    // the damage it applies to: one skill type's or one element's; null for a kind this contract does not name
    scope: { skillType: string } | { element: string } | null
  } | null
}

// compare source versions on each poll and refetch queries with changed inputs

// initial board page, score field, filter counts and stat sample from GET /boards/:id/view
export interface BoardViewResponse {
  page: BoardResponse
  stats: BoardStatsResponse
  counts: BoardCountsResponse
  sample: BoardSampleResponse
}

export interface PulseResponse {
  // the live ruleset, which versions every read
  live: string
  // the boards index: any board's summary
  boards: string
  // the uploads list and its strip
  activity: string
  // the version of names and looks on every list
  people: string
  // the requested board's pages, stats, counts and sample; null without a board
  board: string | null
}

// reports

export interface ReportRequest {
  buildId: string
  reason: 'misread' | 'not_owner' | 'abuse' | 'other'
  details?: string
  turnstileToken: string
}

export interface ReportResponse {
  reportId: string
}

// staff

export interface StaffReport {
  id: string
  // null until staff resolve the rejected UID and assign the build
  buildId: string | null
  // the refused submission a reader's report names
  cardId: string | null
  reason: ReportRequest['reason']
  details: string | null
  status: 'open' | 'resolved' | 'dismissed'
  resolution: string | null
  createdAt: number
  resolvedAt: number | null
  // the assigned staff member, by audit name
  assignedTo: string | null
  assignedAt: number | null
  // an ai check's reading of the report's doubted name, and whether it agrees with the reader's
  suggestion?: { name: string; agrees: boolean } | null
}

export interface ReportNote {
  id: string
  author: string
  body: string
  createdAt: number
}

// stored card image, submission record and parsed build for staff review
export interface StaffSubmissionResponse {
  cardId: string
  status: 'pending' | 'read' | 'rejected' | 'blocked'
  rejectReason: string | null
  // whether Kuro served the image or someone uploaded it
  source: 'kuro' | 'upload'
  // when Kuro drew it, or when it was uploaded
  drawnAt: number
  fetchedAt: number
  // false once retention erased the image
  imageKept: boolean
  // the build created from it, once placed
  buildId: string | null
  // every read, one per reader version, oldest first
  reads: Array<{ parserVer: string; outcome: string; uid: string | null; resonatorId: string | null; at: number }>
  // the submission's events, oldest first
  events: Array<{ at: number; kind: string; actor: string | null; data: unknown }>
  // the newest read in full: its snapshot, flags and corrections
  read: BuildReadResult | null
  // the requested build as stored (staff edits included); null when requested by submission
  build: { id: string; uid: string; snapshot: BuildSnapshot; verified: boolean; removed: boolean } | null
}

// cards whose read did not place a build (GET /admin/reads): refused in the window and not dismissed since, and cards
// waiting too long for their read, newest first
export interface StaffReadsResponse {
  windowDays: number
  // open cards per reason
  counts: Partial<Record<StaffReadReason, number>>
  reads: StaffRead[]
}

// read_failed: every read attempt failed (the reader or storage). stuck: no read finished in time and the upkeep queues it
// again. the rest are the reader's refusals
export type StaffReadReason = 'read_failed' | 'unreadable' | 'uid_unreadable' | 'incomplete_build' | 'stuck'

export interface StaffRead {
  cardId: string
  reason: StaffReadReason
  // when it was refused, or when it was fetched for a stuck card
  at: number
  source: 'kuro' | 'upload'
  imageKept: boolean
  // the uid of its newest read, if any
  uid: string | null
  // the last error of a failed read
  error: string | null
  attempts: number | null
  // the uids of the submitter's session, with their player names; empty for a signed-out submitter or a refusal that recorded none
  owners: Array<{ uid: string; name: string | null }>
}

// builds waiting for staff verification (GET /admin/builds/unverified), the longest wait first
export interface StaffUnverifiedResponse {
  // the number of waiting builds; `builds` has the first 200
  total: number
  builds: StaffUnverifiedBuild[]
}

export interface StaffUnverifiedBuild {
  buildId: string
  resonatorId: string
  // the build's resonator as read (a rover's gender form)
  formId: string
  uid: string
  // the player's name from a verified card, if any
  name: string | null
  // the uid's account address slug; absent for a uid on no account
  slug?: string
  // null until it is scored
  score: number | null
  // as PlayerBuild.wouldRank; null until scored
  wouldRank: number | null
  // the board's size
  total: number
  at: number
}

// restrict staff edits to fields with no effect on scoring or ownership and apply name changes to the player
export interface StaffBuildDetails {
  name?: string
  level?: number
  weaponLevel?: number
  // the weapon, for a build read without one or with one the reader misread
  weaponId?: string
  skillLevels?: Record<string, number>
}

export interface StaffReportsResponse {
  reports: StaffReport[]
}

export interface ReportDetailResponse {
  report: StaffReport
  notes: ReportNote[]
  // the reported build's history
  history: HistoryEvent[]
}

// one entry of a subject's history: the actor, the action and the time
export interface HistoryEvent {
  id: string
  at: number
  actorKind: 'uid' | 'account' | 'admin' | 'system'
  actorId: string | null
  action: string
  data: unknown
}

export interface HistoryResponse {
  subjectKind: string
  subjectId: string
  events: HistoryEvent[]
  // for a uid or an account
  sanctions: Sanction[]
  // for a build, the reports on it; for a uid, the reports on its builds
  reports: StaffReport[]
}

// social: follows and saves; every write requires a signed-in account

export interface FollowedPlayer extends PlayerRef {
  // resonators of their builds, ranked ones first
  faces: string[]
}
export interface FollowsResponse {
  players: FollowedPlayer[]
  // resonator ids
  boards: string[]
}
// the pins stored in the app, merged into the account's follows at sign-in
export interface FollowImportRequest {
  boards?: string[]
  players?: Array<{ uid?: string | null; buildId?: string }>
}

export interface BuildSocialResponse {
  // whether the viewer follows the build's player
  following: boolean
  // saved by the viewer (private to them)
  bookmarked: boolean
}
export interface PlayerSocialResponse {
  // null when the player's follower count is private
  followers: number | null
  following: boolean
  blocked: boolean
}

// uploads from the boards and players the account follows, newest first
export interface FeedResponse {
  rulesetId: string
  rows: ActivityRow[]
  // when the feed was last read; rows after it are new
  seenAt: number | null
  fresh: number
}

// builds saved in a browser while signed out, merged into the account at sign-in
export interface BookmarkImportRequest {
  builds: Array<{ buildId: string; at: number }>
}

export interface BookmarksResponse {
  // newest entries first until deletion, with resonatorId for the board and formId for the card
  builds: Array<{ buildId: string; resonatorId: string; formId: string; player: PlayerRef; at: number }>
}

// showcase card presets

export interface CardPreset {
  id: string
  name: string
  style: CardStyle
  // shared presets open for anyone with the id; their images show once approved
  shared: boolean
  own: boolean
  createdAt: number
  updatedAt: number
}
export interface CardPresetRequest {
  name: string
  style: unknown
  shared?: boolean
}
export interface CardPresetsResponse {
  presets: CardPreset[]
}
