/*
  Author: Runor Ewhro
  description: the /api/lb contract shared by the service and the app, independent of the service's tables.
*/

import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'
import type { CardReadResult } from '@/domain/leaderboard/read'
import type { TrustLevel } from '@/domain/leaderboard/trust'
import type { Role } from '@/domain/leaderboard/permissions'
import type { CardDoc, CardStyle, DocumentKind, ImageFrame, ProfileDoc, ViewsDoc } from '@/domain/leaderboard/documents'
import type { WeaponRole } from '@/domain/leaderboard/ruleset'
import type { ScenarioInput } from '@/domain/leaderboard/scenarioInput'
import type { SkillTypeKey } from '@/domain/entities/stats'
import { canonicalResonatorId } from '@/domain/leaderboard/identity'

export interface ApiError {
  error: {
    code:
      | 'bad_link' | 'not_kuro' | 'fetch_failed' | 'too_large' | 'bad_image'
      | 'not_fresh' | 'uid_unreadable' | 'unreadable' | 'incomplete_build' | 'read_failed' | 'blocked'
      // the card's build was deleted; submitting the card again creates a new build
      | 'deleted'
      | 'duplicate' | 'rate_limited' | 'unauthorized' | 'forbidden' | 'not_found'
      | 'bad_request' | 'turnstile_failed' | 'internal'
      // a sanction blocks this uid or account; the message includes its end
      | 'suspended'
      | 'muted'
      // the board is preparing the requested data (its Energy Regen bands after an upgrade)
      | 'not_ready'
    message: string
  }
}

// cards

export interface SubmitCardRequest {
  // a kuro card link, a discord proxy link, or the card's file name. an image is sent to POST /cards/image?name=<file
  // name> as the body, with the token in x-turnstile-token
  input: string
  // the bot check's token; staff who moderate cards (permission cards.moderate) send none
  turnstileToken?: string
}

// several cards in one submission (POST /cards/batch), with one bot check for all of them
export interface SubmitCardsRequest {
  // each in the form of SubmitCardRequest.input; at most MAX_CARDS_PER_SUBMIT, with repeats sent once
  inputs: string[]
  // as SubmitCardRequest.turnstileToken
  turnstileToken?: string
}

// whether a card can be sent as an uploaded image (POST /cards/image). while false, the app hides the image controls
// and the service refuses the route; the CARD_UPLOADS_OPEN var ("1" or "0") overrides it, as in tests
export const CARD_UPLOADS_OPEN: boolean = false

// links per submission; each counts against the per-minute submit limit
export const MAX_CARDS_PER_SUBMIT = 10

// one input's outcome, in request order, independent of the others
export type SubmitCardResult = { input: string } & ({ ok: true; card: SubmitCardResponse } | { ok: false; error: ApiError['error'] })

export interface SubmitCardsResponse {
  results: SubmitCardResult[]
}

// links in pasted text, split on commas and whitespace (links and card file names contain neither), deduped
export function splitCardInputs(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))]
}

// the card's public status, returned by GET /cards/:id
export interface SubmitCardResponse extends CardStatusResponse {
  // true when this card was submitted before; its current status follows
  duplicate: boolean
}

export type CardStatus = 'pending' | 'reading' | 'scoring' | 'scored' | 'insufficient_data' | 'rejected'

export interface CardStatusResponse {
  cardId: string
  status: CardStatus
  rejectReason?: ApiError['error']['code']
  buildId?: string
  // the resonator on the card (a rover in its own gender form), once the read placed a build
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

// a uid the session acts for, linked to the signed-in account or claimed by this browser's claim session with a fresh
// card, and its settings
export interface SessionUid {
  uid: string
  // the in-game name from its latest card
  name: string | null
  // true when linked to the signed-in account; false when claimed by this browser only
  linked: boolean
  hideUid: boolean
  anonymous: boolean
}

export type LoginProvider = 'discord' | 'google'

// the signed-in account behind a session
export interface AccountSummary {
  id: string
  // the account's profile address, /leaderboard/p/<slug> (domain/leaderboard/people.ts)
  slug: string
  // every role the account has, highest rank first; none for a plain user
  roles: Role[]
  logins: Array<{ provider: LoginProvider; createdAt: number; lastUsedAt: number }>
  // unread notifications, and uploads in the follow feed since its last read
  unread: { notifications: number; feed: number }
  // the account's write limits (domain/leaderboard/trust)
  trust: TrustLevel
  // the sanction stopping the account, if any, whose session can only read and appeal its sanctions (GET
  // /account/sanctions, POST /sanctions/:id/appeal)
  suspension: { sanctionId: string; kind: 'suspend' | 'ban'; reason: string; expiresAt: number | null } | null
  // how often curators acted as the account (POST /staff/act), and the last time; null when never
  actedOn: { count: number; lastAt: number } | null
}

export interface MeResponse {
  // every uid the session acts for, oldest first; their builds belong to the account
  uids: SessionUid[]
  // the signed-in account, which stores the profile and social data; null for a claim session
  account: AccountSummary | null
  expiresAt: number
  // set while a curator acts as this account or uid: the curator's account, and the session's end time
  acting?: { by: string; expiresAt: number }
}

// POST /staff/act: acts as an account, by its profile address or a uid (a linked uid selects its account). `return`
// is the app path to open afterwards
export interface ActRequest {
  uid?: string
  slug?: string
  return?: string
}

// the address the app opens as a page next: it passes cloudflare access, starts the acting session and returns to the
// app with act=on (or act=<error code>)
export interface ActResponse {
  go: string
}

// the sign-in methods this service offers
export interface ProvidersResponse {
  providers: LoginProvider[]
}

// a session uid to act as or release
export interface UidRequest {
  uid: string
}

// either or both: hide the uid (the name shows), or show as Anonymous (only the region shows)
export interface PlayerPatchRequest {
  hideUid?: boolean
  anonymous?: boolean
}

// PATCH /builds/:id: the owner hides a build from everyone else or shows it again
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
  // an Energy Regen range in percent, each a multiple of ER_STEP: at least erMin, under erMax; either may be left open
  erMin?: number
  erMax?: number
  // with an Energy Regen range: the `next` of the page before, which this page continues from
  after?: string
}

// the step of the Energy Regen filter, in percent; a board groups builds in bands of this size
export const ER_STEP = 5

export interface BoardRow {
  rank: number
  buildId: string
  // the resonator on the card: a rover has its gender form, while the board's id covers both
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
  // when kuro first drew this build's card, shown as the build's age; the player's gear may have changed since
  drawnAt: number
  scenario: ScenarioSummary
  // the build's stats in the scenario its row ranks by; null until scored
  stats: BuildStats | null
  // the echo sets the card shows, most pieces first
  sets: SetPieces[]
  // the DPR a row shows: the selected resonator's damage per loop, each loop averaged over its passes; null until
  // scored
  dpr: number | null
  // the player's look when their profile is tuned (an accent or a banner); null or absent for a plain one
  look?: RowLook | null
  // the account's address slug (/leaderboard/p/<slug>); absent for a uid without an account, or an account without a
  // slug
  slug?: string
}

// a customized profile's look for rows outside the profile; media are approved image ids
export interface RowLook {
  // the profile's display name, whose first letter replaces a missing avatar
  displayName: string | null
  accent: string | null
  avatar: string | null
  banner: string | null
  // each image's position in its frame; absent without framing
  avatarFrame?: ImageFrame | null
  bannerFrame?: ImageFrame | null
  // set for an angel's profile (a role given by staff), with the premium look, the mark beside the name and both
  // accents
  angel?: true
  // an angel's second accent; null falls back to one derived from the first
  accent2?: string | null
}

// one Sonata set on a build, with its number of distinct Echo identities
export interface SetPieces {
  id: number
  pieces: number
}

export interface BoardResponse {
  rulesetId: string
  total: number
  // the rank offset of the first row; the next page starts at offset + rows.length. with an Energy Regen range, the
  // count of the range's rows before it
  offset: number
  rows: BoardRow[]
  // with an Energy Regen range: the next page's cursor (BoardQuery.after), null at the board's end. a page ends at its
  // limit or at its read limit, so it can have fewer rows than its limit and a next cursor
  next?: string | null
  // with an Energy Regen range: the last board rank this page read
  searched?: number
}

// GET /boards/:resonatorId/counts: build counts per team and weapon filter, under the board's sequence and server
// filters
export interface BoardCountsResponse {
  rulesetId: string
  total: number
  // by team key
  teams: Record<string, number>
  // by weapon id
  weapons: Record<string, number>
}

// GET /builds/:id/cells/:scenarioId: the team input and damage split of one scored cell
export interface CellDetailResponse {
  scenarioId: string
  contribution: ScoredContribution | null
  input: ScenarioInput | null
  anchors: { baselineDamage: number; benchDamage: number; perfectDamage: number } | null
  programSha256: string | null
}

// one benchmark build of a cell: its stats in a board row's form, its own damage per rotation loop (as the row's dpr)
// and its team's
export interface CellBenchmark {
  stats: BuildStats
  dpr: number
  team: number | null
}

// GET /builds/:id/cells/:scenarioId/benchmarks: the cell's 100% (bench) and 200% (perfect) builds, scored on the same
// anchor state as the build
export interface CellBenchmarksResponse {
  scenarioId: string
  // the build's team damage per loop on its scored build (scoredTeamDamage); its own damage is the row's dpr
  team: number | null
  // the energy regen of the scenario's anchor states: the build's scored state, and the lowest and highest. null when
  // energy regen is not a requirement (one state)
  energyRegen: { at: number; low: number; high: number } | null
  // null where the ruleset has no benchmark cards for the state
  bench: CellBenchmark | null
  perfect: CellBenchmark | null
}

// build detail

export interface ScenarioSummary {
  id: string
  // the resonator this scenario scores; its other members are teammates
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
  // why a cell has no score, e.g. 'no_refs', 'rotation_execution_pending'
  reason: string | null
  score: number | null
  damage: number | null
  // the scored resonator's own damage per rotation
  dpr: number | null
  // the team's damage per rotation as totalled by the rotation editor (`contribution.team.total`), or on an energy
  // regen repair the scored damage per pass (scoredTeamDamage); null or absent until the cell's breakdown is stored,
  // and its cell detail has the total
  teamDpr?: number | null
  // rank on that scenario's board
  rank: number | null
  // builds scored on that scenario's board
  total: number | null
}

export interface ScoredContribution {
  // the selected resonator's damage with each loop averaged over its passes, its Tune Breaks included (excluded when
  // the score has no team.total)
  damage: number
  features: Array<{
    resonatorId: string; skillId: string; label: string; tab: string; skillType: SkillTypeKey[]
    damage: number; weightedDamage: number; sharePct: number
  }>
  // the whole team's results in the run; absent when the score has no team ledger
  team?: TeamLedger
}

// a cell's team damage per rotation from its stored breakdown: the ledger's editor total, or, for a score without
// one, `dpr` plus the teammates' damage. null without a breakdown
export function teamDamageOf(dpr: number | null, resonatorId: string, team: TeamLedger | null | undefined): number | null {
  if (team?.total != null) return team.total
  if (dpr == null || !team?.members.length) return null
  // a rover's ledger entry has the card's form, while the scenario uses the male one
  const own = canonicalResonatorId(resonatorId)
  return dpr + team.members.reduce((sum, member) => canonicalResonatorId(member.resonatorId) === own ? sum : sum + member.damage, 0)
}

// the rotation passes in a scored damage: every scoring program is one loop of this many runs (the opener and three
// later passes, rotationGen/editorProgram.ts packSections)
export const ROTATION_PASSES = 4

// a cell's team damage per rotation on its scored build: for an energy regen repair (deps.erRepair, not short), whose
// breakdown uses the submitted echoes, the scored damage over the program's passes, else its breakdown (teamDamageOf)
export function scoredTeamDamage(cell: { damage: number | null; dpr: number | null }, resonatorId: string,
  team: TeamLedger | null | undefined, repaired: boolean): number | null {
  if (repaired && cell.damage != null) return cell.damage / ROTATION_PASSES
  return teamDamageOf(cell.dpr, resonatorId, team)
}

// the team's part of a scored run: every member's damage, and each teammate effect applied to the scored resonator
export interface TeamLedger {
  // the team's damage per rotation as totalled by the rotation editor: every damage row, Tune Break included, each loop
  // averaged over its passes. absent when the score has no team total
  total?: number
  // each member's damage per rotation as split by the editor, unrounded: loops averaged over their passes, with its own
  // Tune Breaks; a score without `total` excludes Tune Break and rounds each value. the scored member's entry equals
  // `damage`
  members: Array<{ resonatorId: string; damage: number }>
  buffs: TeamBuff[]
}

export interface TeamBuff {
  // the teammate that applied it
  from: string
  // the effect source: the teammate's kit, weapon, main echo or echo set
  source: { type: string; id: string }
  // its name as the game shows it: the state or skill, the passive, the echo, "Rejuvenating Glow 5pc"
  name: string
  // its place in the teammate's kit: "Outro Skill", "Inherent", "Weapon", "Echoes" and so on
  kind: string
  // its changes to the scored resonator, each as a label and its value: "Crit Rate", "+12.5%"
  effects: Array<{ text: string; value: string }>
  // the share of the scored resonator's damage dealt while it was active, in percent
  covers: number
}

export interface BuildDetailResponse {
  scoringStatus: 'scoring' | 'scored' | 'insufficient_data'
  rulesetId: string
  buildId: string
  uid: string | null
  name: string | null
  // the player shows as Anonymous: no uid, name or profile, including in the snapshot
  anonymous?: boolean
  // the player's account address slug, for linking to their profile; absent for a uid on no account
  slug?: string
  // false for a build read from an uploaded image: unranked, and open only to its owner and staff, until its Kuro
  // link is sent or staff confirm it
  verified: boolean
  submittedAt: number
  // when kuro first drew this build's card, or when its image was uploaded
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
  // every entry's build score in board order, best first, reduced to at most 480 evenly spaced ranks on large boards
  field: number[]
}

// one pinned player's place on a board: their listed (best) build there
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
  // the account's address slug (/leaderboard/p/<slug>); absent for a uid without an account, or an account without a
  // slug
  slug?: string
}

// the viewer's pinned players on one board, best first, without players who have no listed build there
export interface BoardPinsResponse {
  rows: BoardPinRow[]
}

// the gear and stats of a board's builds, for the list under a team/weapon and server/sequence filter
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

// the profiles index orders: last card upload, first upload (profile age), stored builds, or in-game name
export type ProfileSort = 'upload' | 'age' | 'builds' | 'name'

// GET /profiles: one page of the uids with a public profile
export interface ProfilesQuery {
  sort?: ProfileSort
  // each sort's natural order is upload newest, age oldest, builds most and name A to Z; true reverses it
  reverse?: boolean
  // the uid's first digit, for a uid shown with its server only (hidden uids are excluded)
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
  // the in-game name on the uid's latest card
  name: string | null
  // the uid's first digit; null with a hidden uid
  region: string | null
  // stored builds across every board
  builds: number
  // resonators of the uid's newest listed builds, as shown on their cards, up to three
  resonators: string[]
  firstSeenAt: number
  lastSeenAt: number
  // the linked account's profile look (approved images only); null for a uid without an account or profile
  look: RowLook | null
  // the account's address slug (/leaderboard/p/<slug>); absent for a uid without an account, or an account without a
  // slug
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
  // the resonator on the card: a rover has its gender form, while the board's id covers both
  formId: string
  // true while the build is being scored on this ruleset
  scoring: boolean
  // the board rank; null when unranked (scoring, unverified, or no verified team can score it)
  rank: number | null
  // a scored unverified build's place on the board if it were verified, excluded from `total`
  wouldRank?: number
  // the board's size
  total: number
  // the build's board score; null when it has none on this ruleset
  score: number | null
  damage: number | null
  sequence: number
  // as BuildDetailResponse.verified
  verified: boolean
  drawnAt: number
  submittedAt: number
  // the scenario of the score; null without one
  scenario: ScenarioSummary | null
  // the weapon on the card, shown for a build with no scenario
  weaponId: string | null
  // the stats in that scenario, or the submitted build's own (its weapon, no teammates) without a score
  stats: BuildStats | null
  sets: SetPieces[]
  // set only on the owner's own profile: the owner hid the build from others
  hidden?: boolean
  // the DPR a row shows: the selected resonator's damage per loop, each loop averaged over its passes; null until
  // scored
  dpr: number | null
}

export interface PlayerProfileResponse {
  rulesetId: string
  // null when the player hides their uid
  uid: string | null
  name: string | null
  region: string | null
  // only the owner can open an anonymous profile, where this flag marks it as hidden from others
  anonymous?: boolean
  // the first time the profile's entry uid was read from a card
  firstSeenAt?: number
  // every stored build, ranked or not
  builds: PlayerBuild[]
  // the player's profile document without unapproved images, which the owner's own view includes
  profile: ProfileDoc | null
  // whether the account is an angel's, with the premium look
  angel?: true
  // the account's slug, when the profile is an account's: its address is /leaderboard/p/<slug>
  slug?: string
}

// activity

export interface ActivityRow {
  buildId: string
  resonatorId: string
  // the resonator on the card: a rover has its gender form, while the board's id covers both
  formId: string
  uid: string | null
  name: string | null
  region: string | null
  anonymous?: boolean
  // true while the build is being scored on this ruleset
  scoring: boolean
  // the board rank of a scored build; null otherwise
  rank: number | null
  // the board's size
  total: number
  // the build's board score; null when it has none on this ruleset
  score: number | null
  damage: number | null
  sequence: number
  // the scenario of the score; null without one
  scenario: ScenarioSummary | null
  // the stats in that scenario, or the submitted build's own (its weapon, no teammates) without a score
  stats: BuildStats | null
  // the weapon on the card, shown for a row with no scenario
  weaponId: string | null
  sets: SetPieces[]
  // the DPR a row shows: the selected resonator's damage per loop, each loop averaged over its passes; null until
  // scored
  dpr: number | null
  // the score of the player's previous build on this board; null for a first entry
  previousScore: number | null
  // the player's look when their profile is tuned; null or absent for a plain one
  look?: RowLook | null
  // the account's address slug (/leaderboard/p/<slug>); absent for a uid without an account, or an account without a
  // slug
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
  // every upload over the last sixteen days per quarter hour, omitting empty quarters; rows contains only the newest
  // few
  slots: ActivitySlot[]
  // every stored build on the server: ranked on a live board, and the rest (scoring, unscorable, hidden by their owner,
  // or on a resonator without a board)
  builds: { ranked: number; unranked: number }
  // every upload since `from` (the request's, clamped to the span) per board
  boards: { from: number; counts: Array<{ resonatorId: string; entries: number }> }
}

// one page of uploads filtered on the server (GET /activity/rows), over every recent upload
export interface ActivityRowsQuery {
  // a window of upload times, start inclusive, end exclusive
  start?: number
  end?: number
  // uploads ranked at or above this: 1 or 10
  rank?: 1 | 10
  // the viewer's own uploads (the session's uids)
  mine?: boolean
  // pinned: uploads on these boards, by these players (uids whose digits show), or by the owners of these builds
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
  // the cursor of the next page; null when no older upload matches
  next: string | null
}

// rulesets

export interface LiveRulesetResponse {
  rulesetId: string
  gameVer: string
  liveAt: number | null
  scenarios: ScenarioSummary[]
}

// the versions behind the leaderboard's reads, each an opaque value that changes with its source; the page polls them
// and refetches the reads with a changed version

// a board's opening read: its first page, score field, team and weapon counts and stat sample, each in its own read's
// form (GET /boards/:id/view)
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

// documents and media

// PUT /players/me/documents/profile, PUT /builds/:id/documents/:kind: the whole document, replacing the last
export interface DocumentResponse<T = ProfileDoc | CardDoc | ViewsDoc> {
  kind: DocumentKind
  ownerId: string
  body: T
  updatedAt: number
}

export type MediaPurpose = 'avatar' | 'banner' | 'card'
export type MediaStatus = 'pending' | 'approved' | 'rejected'

// an uploaded image for its owner and staff, shown to others once approved
export interface MediaItem {
  id: string
  purpose: MediaPurpose
  contentType: string
  byteSize: number
  status: MediaStatus
  createdAt: number
}

export interface MediaListResponse {
  media: MediaItem[]
}

// staff

export interface StaffReport {
  id: string
  // null until a card report's build is placed (the reader refused the card for its uid)
  buildId: string | null
  // the refused card a reader's report names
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
}

export interface ReportNote {
  id: string
  author: string
  body: string
  createdAt: number
}

// a card for staff to inspect: its stored Kuro image (GET /admin/cards/:id/image), its record, and the data read from
// it
export interface StaffCardResponse {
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
  // every read, one per card reader version, oldest first
  reads: Array<{ parserVer: string; outcome: string; uid: string | null; resonatorId: string | null; at: number }>
  // the card's events, oldest first
  events: Array<{ at: number; kind: string; actor: string | null; data: unknown }>
  // the newest read in full: its snapshot, flags and corrections
  read: CardReadResult | null
  // the requested build as stored (staff edits included); null when requested by card
  build: { id: string; uid: string; snapshot: BuildSnapshot; verified: boolean; removed: boolean } | null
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
  // the resonator the card shows (a rover's gender form)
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

// the fields staff can fill in on a build (POST /admin/builds/:id/details), limited to those scoring maxes, so scores
// and ownership are unchanged; a name also renames the player
export interface StaffBuildDetails {
  name?: string
  level?: number
  weaponLevel?: number
  // the weapon, for a card without one or with one the reader misread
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

// warn: recorded only; mute: no profile text, card looks or uploads; suspend: no actions until it expires; ban:
// suspended until lifted, with banned uids excluded from every list
export type SanctionKind = 'warn' | 'mute' | 'suspend' | 'ban'

export interface Sanction {
  id: string
  subjectKind: 'uid' | 'account'
  subjectId: string
  kind: SanctionKind
  reason: string
  reportId: string | null
  issuedBy: string
  createdAt: number
  // when a suspension, or a mute with a length, ends
  expiresAt: number | null
  liftedAt: number | null
  liftedBy: string | null
}

// POST /admin/sanctions; suspensions require `days`
export interface SanctionRequest {
  subjectKind: 'uid' | 'account'
  subjectId: string
  kind: SanctionKind
  reason: string
  reportId?: string
  // a suspension's length (required), or a mute's (omitted: until lifted)
  days?: number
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

// POST /admin/accounts/:id/roles: gives (granted true) or takes one role
export interface RoleRequest {
  role: Role
  granted: boolean
}

export interface RoleResponse {
  id: string
  roles: Role[]
  changed: boolean
}

// social: follows, saves, blocks and notifications; every write requires a signed-in account

// a player ref in social responses; players with a hidden uid are referenced through buildId
export interface PlayerRef {
  uid: string | null
  // one of their listed builds, used to link to a player with a hidden uid; null when there is none
  buildId: string | null
  name: string | null
  // their account's address slug (/leaderboard/p/<slug>), used first for links; absent for a uid on no account
  slug?: string
  // an anonymous player, without a name or reference
  anonymous?: boolean
}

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

// scored: a submitted build finished scoring (data: rank, total, score); dethroned: another player's build took #1
// (actor: that player); appeal: the recipient's appeal was decided (data: status, response); uid_moved: a fresh card
// moved one of the recipient's uids off the account (data: uid)
export type NotificationKind = 'sanction' | 'media' | 'scored' | 'dethroned' | 'appeal' | 'uid_moved'
export interface NotificationItem {
  id: string
  kind: NotificationKind
  at: number
  read: boolean
  // number of grouped repeats since the last read
  count: number
  buildId: string | null
  // the build's board
  resonatorId: string | null
  // the resonator on the build's card
  formId: string | null
  actor: PlayerRef | null
  // kind-specific: a sanction's kind and end, a media item's purpose and outcome
  data: unknown
}
export interface NotificationsResponse {
  notifications: NotificationItem[]
  unread: number
  next: string | null
}

// uploads from the boards and players the account follows, newest first
export interface FeedResponse {
  rulesetId: string
  rows: ActivityRow[]
  // when the feed was last read; rows after it are new
  seenAt: number | null
  fresh: number
}

// the people an account blocks; a block is lifted by its id
export interface BlocksResponse {
  players: Array<PlayerRef & { id: string; at: number }>
}

// builds saved in a browser while signed out, merged into the account at sign-in
export interface BookmarkImportRequest {
  builds: Array<{ buildId: string; at: number }>
}

export interface BookmarksResponse {
  // newest first, until the build is deleted; `resonatorId` is the board's and `formId` the resonator on the card
  builds: Array<{ buildId: string; resonatorId: string; formId: string; player: PlayerRef; at: number }>
}

// appeals

export interface OwnSanction extends Sanction {
  appeal: Appeal | null
}
export interface OwnSanctionsResponse {
  // sanctions on the account and on the uids linked to it, newest first
  sanctions: OwnSanction[]
}
export interface AppealRequest {
  body: string
}
export interface Appeal {
  id: string
  sanctionId: string
  status: 'open' | 'upheld' | 'granted'
  body: string
  response: string | null
  createdAt: number
  decidedAt: number | null
}
export interface StaffAppeal extends Appeal {
  accountId: string
  decidedBy: string | null
  sanction: Sanction
}
export interface StaffAppealsResponse {
  appeals: StaffAppeal[]
}
export interface AppealDecision {
  // granted lifts the sanction
  status: 'upheld' | 'granted'
  response: string
}

// staff review of user-written content

export interface StaffDocument {
  kind: DocumentKind
  ownerId: string
  body: unknown
  updatedAt: number
  reviewedAt: number | null
  reviewedBy: string | null
}
export interface StaffDocumentsResponse {
  documents: StaffDocument[]
  next: string | null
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
