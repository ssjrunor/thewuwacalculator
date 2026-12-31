/*
  Author: Runor Ewhro
  description: the app's api contract, shared by the server and the app: the service state, errors, accounts and
               sessions, people, documents and media, the inbox and moderation, at /api. a feature's own contract
               builds on it (the leaderboard's, domain/leaderboard/api.ts, at /api/lb).
*/

import type { Role } from './permissions'
import type { TrustLevel } from './trust'
import type { ImageFrame } from './profile'
// the documents registry lists every kind, the app's profile and the features' (domain/leaderboard/documents.ts)
import type { AnyDoc, DocumentKind } from '../leaderboard/documents'

// the service state and errors

// what the service accepts: everything, public reads only, or nothing
export type ServiceMode = 'open' | 'read_only' | 'closed'

// the parts of the app a notice can cover alone, each a feature on the app's server
export type ServicePart = 'leaderboard'
export const SERVICE_PARTS: readonly ServicePart[] = ['leaderboard']

// planned work, or an incident, as staff announced it
export interface ServiceNotice {
  id: string
  kind: 'maintenance' | 'incident'
  // the mode from its start until staff end it
  mode: ServiceMode
  message: string
  startsAt: number
  // the expected end; the notice stays in effect past it
  endsAt: number | null
  // oldest first
  updates: Array<{ at: number; message: string }>
  resolvedAt: number | null
  // a notice the rollout governor opened for a ruleset update, with its progress
  rollout?: NoticeRollout
  // the parts it covers; without parts, the whole app
  parts?: ServicePart[]
}

// whether a notice covers a request to a part (null: the app's own routes)
export const noticeCovers = (notice: Pick<ServiceNotice, 'parts'>, part: ServicePart | null): boolean =>
  !notice.parts?.length || (part != null && notice.parts.includes(part))

// a ruleset update's progress: builds scored of those to score, and the expected finish, null before there is a rate
export interface NoticeRollout {
  id: string
  done: number
  total: number
  etaAt: number | null
}

// GET /status
export interface ServiceStatus {
  mode: ServiceMode
  // the notice in effect, and the next announced one
  notice: ServiceNotice | null
  upcoming: ServiceNotice | null
  // ended notices, newest first
  past: ServiceNotice[]
}

export interface ApiError {
  error: {
    code:
      | 'bad_link' | 'not_kuro' | 'fetch_failed' | 'too_large' | 'bad_image'
      | 'not_fresh' | 'uid_unreadable' | 'unreadable' | 'incomplete_build' | 'read_failed' | 'blocked'
      // the build was deleted; submitting it again creates a new build
      | 'deleted'
      | 'duplicate' | 'rate_limited' | 'unauthorized' | 'forbidden' | 'not_found'
      | 'bad_request' | 'turnstile_failed' | 'internal'
      // a sanction blocks this uid or account; the message includes its end
      | 'suspended'
      | 'muted'
      // the board is preparing the requested data (its Energy Regen bands after an upgrade)
      | 'not_ready'
      // staff closed the service or made it read-only; the message is the notice's
      | 'maintenance'
      // storage did not respond; the same request can succeed later
      | 'unavailable'
    message: string
  }
}

// accounts and sessions

// a uid the session acts for, linked to the signed-in account or claimed by this browser's claim session with a fresh
// card, and its settings
export interface SessionUid {
  uid: string
  // the in-game name read with its latest build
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
  // the account's profile address, /leaderboard/p/<slug> (domain/app/people.ts)
  slug: string
  // every role the account has, highest rank first; none for a plain user
  roles: Role[]
  logins: Array<{ provider: LoginProvider; createdAt: number; lastUsedAt: number }>
  // unread notifications, and uploads in the follow feed since its last read
  unread: { notifications: number; feed: number }
  // the account's write limits (domain/app/trust)
  trust: TrustLevel
  // the sanction stopping the account, if any, whose session can only read and appeal its sanctions (GET
  // /account/sanctions, POST /sanctions/:id/appeal)
  suspension: { sanctionId: string; kind: 'suspend' | 'ban'; reason: string; expiresAt: number | null } | null
  // how often curators acted as the account (POST /staff/act), and the last time; null when never
  actedOn: { count: number; lastAt: number } | null
  // whether google sign-in approved drive sync's scope, so POST /account/google/drive gives drive tokens
  drive: boolean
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

// people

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

// the people an account blocks; a block is lifted by its id
export interface BlocksResponse {
  players: Array<PlayerRef & { id: string; at: number }>
}

// documents and media

// PUT /players/me/documents/profile, PUT /builds/:id/documents/:kind: the whole document, replacing the last
export interface DocumentResponse<T = AnyDoc> {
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

// the inbox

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
  // the build's resonator as read (a rover's gender form)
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

// moderation: sanctions, appeals, roles and review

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

// GET /staff/ai: each ai check (services/app/src/platform/ai) with its mode and today's figures; POST /staff/ai/:task
// { mode } sets a mode
export interface StaffAiTask {
  task: string
  mode: 'off' | 'shadow' | 'on'
  model: string
  promptVer: string
  dailyNeurons: number
  // since the start of the day (UTC)
  checks: number
  failed: number
  neurons: number
  outcomes: Partial<Record<'agreed' | 'disagreed' | 'filled' | 'suggested', number>>
}

export interface StaffAiResponse {
  tasks: StaffAiTask[]
}
