/*
  Author: Runor Ewhro
  description: sends typed leaderboard requests through the shared API client.
*/

import type { ActivityResponse, ActivityRowsQuery, ActivityRowsResponse, BoardViewResponse, ProfilesQuery, ProfilesResponse, BoardCountsResponse, BoardPinsResponse, BoardQuery, BoardResponse, BoardSampleResponse, BoardStatsResponse, BoardsResponse, CellBenchmarksResponse, CellCompareResponse, CellDetailResponse, BookmarkImportRequest, BuildDetailResponse, BuildHiddenRequest, FeedResponse, FollowImportRequest, FollowsResponse, CardLoginRequest, LiveRulesetResponse, SubmissionStatusResponse, PulseResponse, BookmarksResponse, BuildSocialResponse, StaffReportsResponse, ReportDetailResponse, ReportNote, StaffReport, StaffSubmissionResponse, StaffBuildDetails, StaffUnverifiedResponse, StaffReadsResponse, CardPreset, CardPresetRequest, CardPresetsResponse, PlayerProfileResponse, PlayerSocialResponse, ReportRequest, SubmitBuildRequest, SubmitBuildsRequest, SubmitBuildsResponse, SubmitBuildResponse } from '@/domain/leaderboard/api'
import type { MeResponse, PlayerPatchRequest, DocumentResponse } from '@/domain/app/api'
import type { CardDoc, ViewsDoc } from '@/domain/leaderboard/documents'
import { call as serverCall, SERVER, query, type CallInit } from '@/application/server/client'

// the leaderboard's prefix on the app's server
export const LB_API = `${SERVER}/lb`
const call = <T>(path: string, init?: CallInit) => serverCall<T>(LB_API, path, init)

export const lbApi = {
  boards: () => call<BoardsResponse>('/boards'),
  board: ({ resonatorId, ...rest }: BoardQuery) => call<BoardResponse>(`/boards/${resonatorId}${query({ ...rest })}`),
  boardStats: (resonatorId: string) => call<BoardStatsResponse>(`/boards/${resonatorId}/stats`),
  // load the first page, stats, counts and sample in one board request
  boardView: (resonatorId: string, limit: number) => call<BoardViewResponse>(`/boards/${resonatorId}/view${query({ limit })}`),
  boardSample: ({ resonatorId, ...rest }: BoardQuery) => call<BoardSampleResponse>(`/boards/${resonatorId}/sample${query({ ...rest })}`),
  // count matching builds per team and weapon under the selected sequence and server
  boardCounts: (resonatorId: string, filter: Pick<BoardQuery, 'sequence' | 'region'> = {}) =>
    call<BoardCountsResponse>(`/boards/${resonatorId}/counts${query({ ...filter })}`),
  // pinned players' places on a board: uids, and builds for players who hide their uid
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) =>
    call<BoardPinsResponse>(`/boards/${resonatorId}/pins${query({ u: pins.uids.join(',') || undefined, b: pins.builds.join(',') || undefined })}`),
  build: (buildId: string) => call<BuildDetailResponse>(`/builds/${buildId}`),
  buildPlayer: (buildId: string) => call<PlayerProfileResponse>(`/builds/${buildId}/player`),
  // an account's profile by its address slug
  personPlayer: (slug: string) => call<PlayerProfileResponse>(`/people/${encodeURIComponent(slug)}`),
  // request the inputs and damage breakdown for a cell outside the best score
  cell: (buildId: string, scenarioId: string) => call<CellDetailResponse>(`/builds/${buildId}/cells/${encodeURIComponent(scenarioId)}`),
  cellBenchmarks: (buildId: string, scenarioId: string) => call<CellBenchmarksResponse>(`/builds/${buildId}/cells/${encodeURIComponent(scenarioId)}/benchmarks`),
  // f: the reply's format; browsers keep a versioned reply for hours, so a new format needs a new address
  cellCompare: (buildId: string, scenarioId: string) => call<CellCompareResponse>(`/builds/${buildId}/cells/${encodeURIComponent(scenarioId)}/compare?f=2`),
  player: (uid: string) => call<PlayerProfileResponse>(`/players/${uid}`),
  // one page of the profiles index
  profiles: ({ reverse, ...rest }: ProfilesQuery) => call<ProfilesResponse>(`/profiles${query({ ...rest, reverse: reverse ? 1 : undefined })}`),
  liveRuleset: () => call<LiveRulesetResponse>('/rulesets/live'),
  activity: (limit = 20, from?: number) => call<ActivityResponse>(`/activity${query({ limit, from })}`),
  // one page of the activity list under its filters, picked from every recent upload
  activityRows: ({ boards, uids, builds, qBoards, mine, rank, ...rest }: ActivityRowsQuery) => call<ActivityRowsResponse>(`/activity/rows${query({ ...rest,
    rank, mine: mine ? 1 : undefined, pins: boards || uids || builds ? 1 : undefined, boards: boards?.join(','), u: uids?.join(','), b: builds?.join(','),
    qb: qBoards?.join(',') })}`),
  // poll source versions for the current board
  pulse: (board?: string) => call<PulseResponse>(`/pulse${query({ board })}`),

  // include hidden builds in the viewer's profile
  myProfile: () => call<PlayerProfileResponse>('/players/me/profile'),
  setHidden: (buildId: string, hidden: boolean) => call<void>(`/builds/${buildId}`, { method: 'PATCH', json: { hidden } satisfies BuildHiddenRequest }),
  // a uid the session has: its hide-uid and anonymous settings
  patchUid: (uid: string, patch: PlayerPatchRequest) => call<MeResponse>(`/players/me/uids/${uid}`, { method: 'PATCH', json: patch }),
  login: (request: CardLoginRequest) => call<MeResponse>('/auth/card', { method: 'POST', json: request }),
  // release a local UID claim and return success after the last claim
  release: (uid: string) => call<MeResponse | { ok: true }>('/auth/release', { method: 'POST', json: { uid } }),
  submit: (request: SubmitBuildRequest) => call<SubmitBuildResponse>('/cards', { method: 'POST', json: request }),
  // submit multiple builds with one bot check and separate results
  submitMany: (request: SubmitBuildsRequest) => call<SubmitBuildsResponse>('/cards/batch', { method: 'POST', json: request }),
  // upload enabled card images and resolve Kuro filenames through the service
  submitImage: (image: File, turnstileToken: string | null) => call<SubmitBuildResponse>(`/cards/image${query({ name: image.name })}`,
    { method: 'POST', body: image, headers: { 'Content-Type': image.type, ...turnstileToken ? { 'X-Turnstile-Token': turnstileToken } : {} } }),
  submissionStatus: (submissionId: string) => call<SubmissionStatusResponse>(`/cards/${submissionId}`),
  deleteBuild: (buildId: string) => call<void>(`/builds/${buildId}`, { method: 'DELETE' }),
  report: (request: ReportRequest) => call<void>('/reports', { method: 'POST', json: request }),

  // the account's pins (the service calls them follows): players and boards
  pins: () => call<FollowsResponse>('/follows'),
  // merge local pins and return the updated account pins
  importPins: (request: FollowImportRequest) => call<FollowsResponse>('/follows/import', { method: 'POST', json: request }),
  // identify players by UID or by build when the UID is hidden
  pinPlayer: (ref: string) => call<FollowsResponse>(`/follows/players/${ref}`, { method: 'PUT' }),
  unpinPlayer: (ref: string) => call<FollowsResponse>(`/follows/players/${ref}`, { method: 'DELETE' }),
  pinBoard: (resonatorId: string) => call<FollowsResponse>(`/follows/boards/${resonatorId}`, { method: 'PUT' }),
  unpinBoard: (resonatorId: string) => call<FollowsResponse>(`/follows/boards/${resonatorId}`, { method: 'DELETE' }),
  // uploads from the account's pins, newest first, with the number added since its last read
  feed: () => call<FeedResponse>('/feed'),
  // marks everything in the feed as read
  feedSeen: () => call<void>('/feed/seen', { method: 'POST' }),
  // how many accounts pin a player (null when the player hides it), and whether the viewer does
  playerSocial: (ref: string) => call<PlayerSocialResponse>(`/players/${ref}/social`),

  // saved builds and board views
  bookmarks: () => call<BookmarksResponse>('/bookmarks'),
  save: (buildId: string) => call<void>(`/builds/${buildId}/bookmark`, { method: 'PUT' }),
  unsave: (buildId: string) => call<void>(`/builds/${buildId}/bookmark`, { method: 'DELETE' }),
  // merge local saves and return the updated account list
  importSaves: (request: BookmarkImportRequest) => call<BookmarksResponse>('/bookmarks/import', { method: 'POST', json: request }),
  views: () => call<DocumentResponse<ViewsDoc> | null>('/account/documents/views'),
  putViews: (body: ViewsDoc) => call<DocumentResponse<ViewsDoc>>('/account/documents/views', { method: 'PUT', json: body }),

  // card looks: one per resonator, used by all its builds, and named presets
  putCard: (resonatorId: string, body: CardDoc) => call<DocumentResponse<CardDoc>>(`/players/me/cards/${resonatorId}`, { method: 'PUT', json: body }),
  // restores the default look
  deleteCard: (resonatorId: string) => call<void>(`/players/me/cards/${resonatorId}`, { method: 'DELETE' }),
  presets: () => call<CardPresetsResponse>('/presets'),
  createPreset: (request: CardPresetRequest) => call<CardPreset>('/presets', { method: 'POST', json: request }),
  updatePreset: (id: string, request: Partial<CardPresetRequest>) => call<CardPreset>(`/presets/${id}`, { method: 'PATCH', json: request }),
  deletePreset: (id: string) => call<void>(`/presets/${id}`, { method: 'DELETE' }),

  // whether the viewer follows the build's player and saved the build
  buildSocial: (buildId: string) => call<BuildSocialResponse>(`/builds/${buildId}/social`),

  // staff
  staff: {
    reports: () => call<StaffReportsResponse>('/staff/reports'),
    report: (id: string) => call<ReportDetailResponse>(`/staff/reports/${id}`),
    take: (id: string, take: boolean) => call<StaffReport>(`/staff/reports/${id}/assign`, { method: 'POST', json: { take } }),
    note: (id: string, body: string) => call<ReportNote>(`/staff/reports/${id}/notes`, { method: 'POST', json: { body } }),
    resolve: (id: string, body: { status: 'resolved' | 'dismissed'; resolution?: string; hideBuild?: boolean }) =>
      call<unknown>(`/staff/reports/${id}`, { method: 'POST', json: body }),
    // the submission a build was read from, and the data read from it
    buildSubmission: (buildId: string) => call<StaffSubmissionResponse>(`/staff/builds/${buildId}/card`),
    submission: (id: string) => call<StaffSubmissionResponse>(`/staff/cards/${id}`),
    // the stored card image; the staff session cookie authorizes it
    cardImageUrl: (id: string) => `${LB_API}/staff/cards/${id}/image`,
    reread: (submissionId: string) => call<unknown>(`/staff/cards/${submissionId}/reread`, { method: 'POST' }),
    setUid: (submissionId: string, uid: string) => call<{ ok: true; buildId: string }>(`/staff/cards/${submissionId}/uid`, { method: 'POST', json: { uid } }),
    rescore: (buildId: string) => call<unknown>(`/staff/builds/${buildId}/rescore`, { method: 'POST' }),
    // builds read from uploaded images, waiting to be verified
    unverified: () => call<StaffUnverifiedResponse>('/staff/builds/unverified'),
    hide: (buildId: string) => call<unknown>(`/staff/builds/${buildId}/hide`, { method: 'POST' }),
    // verifies a build read from an uploaded image, or revokes that
    verify: (buildId: string, verified: boolean) => call<unknown>(`/staff/builds/${buildId}/verified`, { method: 'POST', json: { verified } }),
    // fills in the fields scoring maxes; a name renames the player too
    fillIn: (buildId: string, details: StaffBuildDetails) => call<unknown>(`/staff/builds/${buildId}/details`, { method: 'POST', json: details }),
    // cards whose read placed no build, and what staff can do with them
    reads: () => call<StaffReadsResponse>('/staff/reads'),
    rereadMany: (ids: string[]) => call<{ queued: number; skipped: Array<{ cardId: string; reason: string }> }>('/staff/reads/reread',
      { method: 'POST', json: { ids } }),
    dismissRead: (submissionId: string) => call<unknown>(`/staff/cards/${submissionId}/dismiss`, { method: 'POST' }),
    blockCard: (submissionId: string) => call<unknown>(`/staff/cards/${submissionId}/block`, { method: 'POST' }),
  },
}
