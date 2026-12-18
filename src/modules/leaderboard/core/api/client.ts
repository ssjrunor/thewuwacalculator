/*
  Author: Runor Ewhro
  description: typed fetch client for /api/lb using the domain/leaderboard contract.
*/

import type {
  ActivityResponse, ActivityRowsQuery, ActivityRowsResponse, ApiError, BoardViewResponse, ProfilesQuery, ProfilesResponse, BoardCountsResponse, BoardPinsResponse, BoardQuery, BoardResponse, BoardSampleResponse, BoardStatsResponse, BoardsResponse, CellBenchmarksResponse, CellDetailResponse,
  BookmarkImportRequest, BuildDetailResponse, BuildHiddenRequest, FeedResponse, FollowImportRequest, FollowsResponse, CardLoginRequest, LiveRulesetResponse, CardStatusResponse, MeResponse,
  NotificationsResponse, PlayerPatchRequest, PulseResponse, ProvidersResponse, LoginProvider, BookmarksResponse,
  BuildSocialResponse, DocumentResponse, MediaItem, MediaListResponse, MediaPurpose,
  OwnSanctionsResponse, Appeal, StaffReportsResponse, ReportDetailResponse, ReportNote, StaffReport, SanctionRequest, Sanction,
  StaffAppealsResponse, StaffCardResponse, StaffBuildDetails, StaffUnverifiedResponse, AppealDecision, StaffDocumentsResponse, HistoryResponse, BlocksResponse, CardPreset, CardPresetRequest, CardPresetsResponse, PlayerProfileResponse, PlayerSocialResponse, ReportRequest, SubmitCardRequest, SubmitCardsRequest, SubmitCardsResponse,
  SubmitCardResponse, ActRequest, ActResponse,
} from '@/domain/leaderboard/api'
import type { CardDoc, ProfileDoc, ViewsDoc } from '@/domain/leaderboard/documents'
import { reasonText } from '@/domain/leaderboard/messages'
import { noteResponse, serverTiming } from '@/shared/lib/requestTiming'

const LB_API = '/api/lb'

export class LbError extends Error {
  readonly status: number
  readonly code: ApiError['error']['code']
  constructor(status: number, code: ApiError['error']['code'], message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

// a refusal's message: the service's own, or the line for its code
function failureOf(status: number, body: ApiError | null): LbError {
  const error = body?.error
  const message = typeof error?.message === 'string' && error.message.trim() ? error.message : reasonText(error?.code ?? 'internal')
  return new LbError(status, error?.code ?? 'internal', message)
}

// plain reads in flight, by address: a second request for a pending read (StrictMode's second effect run in dev, two
// views of one board) shares its response
const inflight = new Map<string, Promise<unknown>>()

// the version of a path's inputs from the page's pulse (set in core/api/queries.ts). a read sends it as `v`, which
// skips edge copies older than the change
let versionOf: (path: string) => string | undefined = () => undefined
export const setReadVersions = (of: (path: string) => string | undefined) => { versionOf = of }

// how long after the page's own write (or a settled card) its reads send `fresh`, which the service responds to
// uncached, so the refetches show the write
const FRESH_MS = 10_000
let freshUntil = 0
export const markFresh = () => { freshUntil = Date.now() + FRESH_MS }

// a read's address: its path with the version of its inputs, and `fresh` after a write
function addressOf(path: string): string {
  const v = versionOf(path)
  const extra = [v ? `v=${encodeURIComponent(v)}` : null, Date.now() < freshUntil ? 'fresh=1' : null].filter(Boolean)
  return extra.length ? `${path}${path.includes('?') ? '&' : '?'}${extra.join('&')}` : path
}

function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  // a write always runs; a read (a GET with only hints such as priority) shares a pending one
  if (init && ((init.method ?? 'GET') !== 'GET' || init.json !== undefined || init.body != null)) {
    return send<T>(path, path, init).then((body) => { markFresh(); return body })
  }
  const address = addressOf(path)
  const pending = inflight.get(address)
  if (pending) return pending as Promise<T>
  const started = send<T>(path, address, init).finally(() => inflight.delete(address))
  inflight.set(address, started)
  return started
}

async function send<T>(path: string, address: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {}
  const sent = performance.now()
  const response = await fetch(`${LB_API}${address}`, {
    credentials: 'include',
    ...rest,
    headers: { ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  if (response.status === 204) return undefined as T
  const headed = performance.now()
  const text = await response.text().catch(() => '')
  let body: T | ApiError | null = null
  try { body = text ? JSON.parse(text) as T | ApiError : null } catch { body = null }
  // the timing logs (shared/lib/requestTiming.ts) match this name to the query that requested it
  const timing = { path, status: response.status, headersMs: headed - sent, bodyMs: performance.now() - headed,
    ...serverTiming(response.headers.get('server-timing')), chars: text.length }
  if (!response.ok) {
    const failure = failureOf(response.status, body as ApiError | null)
    noteResponse(failure, timing)
    throw failure
  }
  noteResponse(body, timing)
  return body as T
}

// the image at an https link as a file for prepareImage, fetched by the worker because most image hosts block
// cross-origin fetches
async function linkedImage(url: string): Promise<File> {
  const response = await fetch(`${LB_API}/media/link`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
  })
  if (!response.ok) throw failureOf(response.status, await response.json().catch(() => null) as ApiError | null)
  const blob = await response.blob()
  const name = new URL(url).pathname.split('/').pop() || 'image'
  return new File([blob], name, { type: blob.type })
}

const query = (params: Record<string, string | number | undefined>) => {
  const entries = Object.entries(params).filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== '')
  return entries.length ? `?${new URLSearchParams(entries.map(([key, value]) => [key, String(value)]))}` : ''
}

export const lbApi = {
  boards: () => call<BoardsResponse>('/boards'),
  board: ({ resonatorId, ...rest }: BoardQuery) => call<BoardResponse>(`/boards/${resonatorId}${query({ ...rest })}`),
  boardStats: (resonatorId: string) => call<BoardStatsResponse>(`/boards/${resonatorId}/stats`),
  // a board's opening read: its first page, stats, counts and whole-board sample (core/api/boardView.ts)
  boardView: (resonatorId: string, limit: number) => call<BoardViewResponse>(`/boards/${resonatorId}/view${query({ limit })}`),
  boardSample: ({ resonatorId, ...rest }: BoardQuery) => call<BoardSampleResponse>(`/boards/${resonatorId}/sample${query({ ...rest })}`),
  // how many builds each team and weapon filter matches, under the same sequence and server filters
  boardCounts: (resonatorId: string, filter: Pick<BoardQuery, 'sequence' | 'region'> = {}) =>
    call<BoardCountsResponse>(`/boards/${resonatorId}/counts${query({ ...filter })}`),
  // pinned players' places on a board: uids, and builds for players who hide their uid
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) =>
    call<BoardPinsResponse>(`/boards/${resonatorId}/pins${query({ u: pins.uids.join(',') || undefined, b: pins.builds.join(',') || undefined })}`),
  build: (buildId: string) => call<BuildDetailResponse>(`/builds/${buildId}`),
  buildPlayer: (buildId: string) => call<PlayerProfileResponse>(`/builds/${buildId}/player`),
  // an account's profile by its address slug
  personPlayer: (slug: string) => call<PlayerProfileResponse>(`/people/${encodeURIComponent(slug)}`),
  // one scored cell's team input and damage split; the detail includes only the best cell's
  cell: (buildId: string, scenarioId: string) => call<CellDetailResponse>(`/builds/${buildId}/cells/${encodeURIComponent(scenarioId)}`),
  cellBenchmarks: (buildId: string, scenarioId: string) => call<CellBenchmarksResponse>(`/builds/${buildId}/cells/${encodeURIComponent(scenarioId)}/benchmarks`),
  player: (uid: string) => call<PlayerProfileResponse>(`/players/${uid}`),
  // one page of the profiles index
  profiles: ({ reverse, ...rest }: ProfilesQuery) => call<ProfilesResponse>(`/profiles${query({ ...rest, reverse: reverse ? 1 : undefined })}`),
  liveRuleset: () => call<LiveRulesetResponse>('/rulesets/live'),
  activity: (limit = 20, from?: number) => call<ActivityResponse>(`/activity${query({ limit, from })}`),
  // one page of the activity list under its filters, picked from every recent upload
  activityRows: ({ boards, uids, builds, qBoards, mine, rank, ...rest }: ActivityRowsQuery) => call<ActivityRowsResponse>(`/activity/rows${query({ ...rest,
    rank, mine: mine ? 1 : undefined, pins: boards || uids || builds ? 1 : undefined, boards: boards?.join(','), u: uids?.join(','), b: builds?.join(','),
    qb: qBoards?.join(',') })}`),
  // the versions behind the live reads and the board in view, polled by the page (core/api/pulse.ts)
  pulse: (board?: string) => call<PulseResponse>(`/pulse${query({ board })}`),

  // the signed-in viewer, requested first at high priority, because the chrome renders from it
  me: () => call<MeResponse>('/me', { priority: 'high' }),
  // the viewer's own profile: every build, including hidden ones
  myProfile: () => call<PlayerProfileResponse>('/players/me/profile'),
  setHidden: (buildId: string, hidden: boolean) => call<void>(`/builds/${buildId}`, { method: 'PATCH', json: { hidden } satisfies BuildHiddenRequest }),
  // a uid the session has: its hide-uid and anonymous settings
  patchUid: (uid: string, patch: PlayerPatchRequest) => call<MeResponse>(`/players/me/uids/${uid}`, { method: 'PATCH', json: patch }),
  login: (request: CardLoginRequest) => call<MeResponse>('/auth/card', { method: 'POST', json: request }),
  logout: () => call<void>('/auth/logout', { method: 'POST' }),
  // ends a curator's acting session and returns to their own
  endActing: () => call<void>('/auth/act/end', { method: 'POST' }),
  // releases a uid claimed by this browser; returns { ok } after the last one
  release: (uid: string) => call<MeResponse | { ok: true }>('/auth/release', { method: 'POST', json: { uid } }),
  submit: (request: SubmitCardRequest) => call<SubmitCardResponse>('/cards', { method: 'POST', json: request }),
  // submits several cards under one bot check, each with its own result
  submitMany: (request: SubmitCardsRequest) => call<SubmitCardsResponse>('/cards/batch', { method: 'POST', json: request }),
  // uploads a card's image (refused while CARD_UPLOADS_OPEN is off); a file with a Kuro name is fetched from Kuro by
  // the service
  submitImage: (image: File, turnstileToken: string | null) => call<SubmitCardResponse>(`/cards/image${query({ name: image.name })}`,
    { method: 'POST', body: image, headers: { 'Content-Type': image.type, ...turnstileToken ? { 'X-Turnstile-Token': turnstileToken } : {} } }),
  cardStatus: (cardId: string) => call<CardStatusResponse>(`/cards/${cardId}`),
  deleteBuild: (buildId: string) => call<void>(`/builds/${buildId}`, { method: 'DELETE' }),
  report: (request: ReportRequest) => call<void>('/reports', { method: 'POST', json: request }),

  // the account's pins (the service calls them follows): players and boards
  pins: () => call<FollowsResponse>('/follows'),
  // merges the pins stored in this browser into the account's; returns the account's pins after the merge
  importPins: (request: FollowImportRequest) => call<FollowsResponse>('/follows/import', { method: 'POST', json: request }),
  // a player is identified by uid, or by one of their builds when the uid is hidden; each call returns the pins after
  // the change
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
  // the account's notifications, newest first; `before` is the previous page's `next`
  notifications: (before?: string) => call<NotificationsResponse>(`/notifications${query({ before })}`),
  // marks these read, or every one without ids
  readNotifications: (ids?: string[]) => call<void>('/notifications/read', { method: 'POST', json: ids ? { ids } : {} }),

  // accounts
  providers: () => call<ProvidersResponse>('/auth/providers'),
  // a full page load: the provider signs in and redirects the browser to `back` with ?signin=
  signInUrl: (provider: LoginProvider, back: string) => `${LB_API}/auth/oauth/${provider}/start${query({ return: back })}`,
  // deletes the account with its pins, saves, looks, presets and uploads; builds remain on their uids
  deleteAccount: () => call<{ ok: true }>('/account', { method: 'DELETE' }),
  removeLogin: (provider: LoginProvider) => call<void>(`/account/logins/${provider}`, { method: 'DELETE' }),
  unlinkUid: (uid: string) => call<void>(`/account/uids/${uid}`, { method: 'DELETE' }),

  // saved builds and board views
  bookmarks: () => call<BookmarksResponse>('/bookmarks'),
  save: (buildId: string) => call<void>(`/builds/${buildId}/bookmark`, { method: 'PUT' }),
  unsave: (buildId: string) => call<void>(`/builds/${buildId}/bookmark`, { method: 'DELETE' }),
  // builds saved in this browser while signed out; returns the account's saved builds after the merge
  importSaves: (request: BookmarkImportRequest) => call<BookmarksResponse>('/bookmarks/import', { method: 'POST', json: request }),
  views: () => call<DocumentResponse<ViewsDoc> | null>('/account/documents/views'),
  putViews: (body: ViewsDoc) => call<DocumentResponse<ViewsDoc>>('/account/documents/views', { method: 'PUT', json: body }),

  // a profile's text and images
  putProfile: (body: ProfileDoc) => call<DocumentResponse<ProfileDoc>>('/players/me/documents/profile', { method: 'PUT', json: body }),
  // an image prepared by prepareImage
  upload: (purpose: MediaPurpose, image: Blob) => call<MediaItem>(`/media${query({ purpose })}`, { method: 'POST', body: image, headers: { 'Content-Type': image.type } }),
  linkedImage,
  myMedia: () => call<MediaListResponse>('/media'),
  // deletes one of the account's uploads, which removes it from its profile and looks
  deleteMedia: (id: string) => call<void>(`/media/${id}`, { method: 'DELETE' }),

  // card looks: one per resonator, used by all its builds, and named presets
  putCard: (resonatorId: string, body: CardDoc) => call<DocumentResponse<CardDoc>>(`/players/me/cards/${resonatorId}`, { method: 'PUT', json: body }),
  // restores the default look
  deleteCard: (resonatorId: string) => call<void>(`/players/me/cards/${resonatorId}`, { method: 'DELETE' }),
  presets: () => call<CardPresetsResponse>('/presets'),
  createPreset: (request: CardPresetRequest) => call<CardPreset>('/presets', { method: 'POST', json: request }),
  updatePreset: (id: string, request: Partial<CardPresetRequest>) => call<CardPreset>(`/presets/${id}`, { method: 'PATCH', json: request }),
  deletePreset: (id: string) => call<void>(`/presets/${id}`, { method: 'DELETE' }),
  mediaUrl: (id: string) => `${LB_API}/media/${id}`,

  // whether the viewer follows the build's player and saved the build
  buildSocial: (buildId: string) => call<BuildSocialResponse>(`/builds/${buildId}/social`),

  // people the account blocks, whose inbox items are hidden from it
  blocks: () => call<BlocksResponse>('/blocks'),
  // a player by uid or one of their builds
  block: (ref: string) => call<BlocksResponse>(`/blocks/${ref}`, { method: 'PUT' }),
  // a block by its id, or a ref to the person
  unblock: (ref: string) => call<BlocksResponse>(`/blocks/${ref}`, { method: 'DELETE' }),

  // sanctions on the viewer, and appeals
  sanctions: () => call<OwnSanctionsResponse>('/account/sanctions'),
  appeal: (sanctionId: string, body: string) => call<Appeal>(`/sanctions/${sanctionId}/appeal`, { method: 'POST', json: { body } }),

  // staff
  staff: {
    reports: () => call<StaffReportsResponse>('/staff/reports'),
    report: (id: string) => call<ReportDetailResponse>(`/staff/reports/${id}`),
    take: (id: string, take: boolean) => call<StaffReport>(`/staff/reports/${id}/assign`, { method: 'POST', json: { take } }),
    note: (id: string, body: string) => call<ReportNote>(`/staff/reports/${id}/notes`, { method: 'POST', json: { body } }),
    resolve: (id: string, body: { status: 'resolved' | 'dismissed'; resolution?: string; hideBuild?: boolean }) =>
      call<unknown>(`/staff/reports/${id}`, { method: 'POST', json: body }),
    sanction: (request: SanctionRequest) => call<Sanction>('/staff/sanctions', { method: 'POST', json: request }),
    // the address that starts acting as an account or uid, opened as a page (it passes cloudflare access first)
    act: (request: ActRequest) => call<ActResponse>('/staff/act', { method: 'POST', json: request }),
    lift: (id: string) => call<unknown>(`/staff/sanctions/${id}/lift`, { method: 'POST' }),
    history: (kind: string, id: string) => call<HistoryResponse>(`/staff/history/${kind}/${id}`),
    appeals: (status: 'open' | 'upheld' | 'granted' = 'open') => call<StaffAppealsResponse>(`/staff/appeals${query({ status })}`),
    decide: (id: string, decision: AppealDecision) => call<unknown>(`/staff/appeals/${id}`, { method: 'POST', json: decision }),
    documents: (status: 'unreviewed' | 'reviewed' = 'unreviewed', cursor?: string) => call<StaffDocumentsResponse>(`/staff/documents${query({ status, cursor })}`),
    reviewed: (kind: string, ownerId: string, updatedAt: number) => call<unknown>(`/staff/documents/${kind}/${ownerId}/reviewed`, { method: 'POST', json: { updatedAt } }),
    clear: (kind: string, ownerId: string) => call<unknown>(`/staff/documents/${kind}/${ownerId}`, { method: 'DELETE' }),
    media: (status: 'pending' | 'approved' | 'rejected' = 'pending') => call<MediaListResponse>(`/staff/media${query({ status })}`),
    reviewMedia: (id: string, status: 'approved' | 'rejected') => call<MediaItem>(`/staff/media/${id}`, { method: 'POST', json: { status } }),
    // the card a build was read from, and the data read from it
    buildCard: (buildId: string) => call<StaffCardResponse>(`/staff/builds/${buildId}/card`),
    card: (id: string) => call<StaffCardResponse>(`/staff/cards/${id}`),
    // the stored card image; the staff session cookie authorizes it
    cardImageUrl: (id: string) => `${LB_API}/staff/cards/${id}/image`,
    reread: (cardId: string) => call<unknown>(`/staff/cards/${cardId}/reread`, { method: 'POST' }),
    setUid: (cardId: string, uid: string) => call<{ ok: true; buildId: string }>(`/staff/cards/${cardId}/uid`, { method: 'POST', json: { uid } }),
    rescore: (buildId: string) => call<unknown>(`/staff/builds/${buildId}/rescore`, { method: 'POST' }),
    // builds read from uploaded images, waiting to be verified
    unverified: () => call<StaffUnverifiedResponse>('/staff/builds/unverified'),
    hide: (buildId: string) => call<unknown>(`/staff/builds/${buildId}/hide`, { method: 'POST' }),
    // verifies a build read from an uploaded image, or revokes that
    verify: (buildId: string, verified: boolean) => call<unknown>(`/staff/builds/${buildId}/verified`, { method: 'POST', json: { verified } }),
    // fills in the fields scoring maxes; a name renames the player too
    fillIn: (buildId: string, details: StaffBuildDetails) => call<unknown>(`/staff/builds/${buildId}/details`, { method: 'POST', json: details }),
  },
}
