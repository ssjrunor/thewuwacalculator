/*
  Author: Runor Ewhro
  description: leaderboard reads as queries: one key per request (lbKeys) and
               the options that fetch it (lbq). every key starts with ['lb'], so a
               viewer change (a settled submit, a sign-in, an edit) invalidates
               all of them at once, and each region refetches while showing its
               last data.
*/

import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { BoardQuery, MeResponse, ProfilesQuery } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { LbError, lbApi } from './client'
import { restoreLb } from './persist'
import { boardPart } from './boardView'

// the first page's size (model/boardFilter.ts PAGE)
const FIRST_PAGE = 100
// a board's own first page, unfiltered: one of the reads a board opens with (api/boardView.ts)
const opening = (q: BoardQuery) => !q.offset && !q.team && !q.weapon && !q.region && q.sequence == null && (q.limit ?? FIRST_PAGE) === FIRST_PAGE


// a player as the page reaches them: by uid, or through one of their builds when the uid is hidden
interface WhoRef { uid: string | null; buildId: string }

export const lbKeys = {
  all: ['lb'] as const,
  me: () => ['lb', 'me'] as const,
  boards: () => ['lb', 'boards'] as const,
  live: () => ['lb', 'live'] as const,
  activity: (limit: number, from?: number) => ['lb', 'activity', limit, from ?? null] as const,
  board: (query: BoardQuery) => ['lb', 'board', query.resonatorId, query] as const,
  boardOf: (resonatorId: string) => ['lb', 'board', resonatorId] as const,
  boardStats: (resonatorId: string) => ['lb', 'board-stats', resonatorId] as const,
  boardSample: (query: BoardQuery) => ['lb', 'board-sample', query.resonatorId, query] as const,
  boardCounts: (resonatorId: string) => ['lb', 'board-counts', resonatorId] as const,
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) => ['lb', 'board-pins', resonatorId, pins] as const,
  build: (buildId: string) => ['lb', 'build', buildId] as const,
  cell: (buildId: string, scenarioId: string) => ['lb', 'cell', buildId, scenarioId] as const,
  cellBenchmarks: (buildId: string, scenarioId: string) => ['lb', 'cell-benchmarks', buildId, scenarioId] as const,
  player: (who: WhoRef) => ['lb', 'player', who.uid ? `u:${who.uid}` : `b:${who.buildId}`] as const,
  myProfile: () => ['lb', 'my-profile'] as const,
  profiles: (query: Omit<ProfilesQuery, 'offset'>) => ['lb', 'profiles', query] as const,
  playerSocial: (ref: string) => ['lb', 'player-social', ref] as const,
  bookmarks: () => ['lb', 'bookmarks'] as const,
  buildSocial: (buildId: string) => ['lb', 'build-social', buildId] as const,
  feed: (account: string) => ['lb', 'feed', account] as const,
  notifications: () => ['lb', 'notifications'] as const,
  sanctions: () => ['lb', 'sanctions'] as const,
  blocks: () => ['lb', 'blocks'] as const,
  media: () => ['lb', 'media'] as const,
  presets: () => ['lb', 'presets'] as const,
  staff: () => ['lb', 'staff'] as const,
  staffList: (queue: 'reports' | 'unverified' | 'appeals' | 'documents' | 'media') => ['lb', 'staff', queue] as const,
  staffReport: (id: string) => ['lb', 'staff', 'report', id] as const,
  staffBuildCard: (buildId: string) => ['lb', 'staff', 'build-card', buildId] as const,
  staffCard: (cardId: string) => ['lb', 'staff', 'card', cardId] as const,
  pulse: () => ['lb', 'pulse'] as const,
  // worked out in the page from reads (an opened build's card); the key starts with its build's id
  computed: (key: string) => ['lb', 'computed', key] as const,
}

// rows the activity page lists
export const ACTIVITY_ROWS = 200

// local days the activity strip draws, today last
export const ACTIVITY_DAYS = 15

// the strip's first local midnight: the activity page's per-board counts start there
export function activityFrom(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (ACTIVITY_DAYS - 1)).getTime()
}

// how often the page asks what changed (lbq.pulse, paused while the tab is hidden); the reads whose source changed
// refetch then, and only those (api/pulse.ts)
export const LIVE_MS = 60_000

// how long a read nothing shows stays cached: a board's later pages (their rows live in the board's list) briefly,
// and what a hover card read (a player, a teammate's cell) long enough for the pointer to come back to it
const PASSING_MS = 30_000
const HOVER_KEEP_MS = 5 * 60_000

// leaderboard reads refetch when the pulse says their source changed; the pulse and the viewer (/me) also refetch on
// focus
queryClient.setQueryDefaults(lbKeys.all, { refetchOnWindowFocus: false })

export const lbq = {
  // the signed-in viewer: null comes only from a 401 and means signed out, and other failures retry
  me: () => queryOptions({
    queryKey: lbKeys.me(),
    queryFn: (): Promise<MeResponse | null> => lbApi.me().catch((error: unknown) => {
      if (error instanceof LbError && error.status === 401) return null
      throw error
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    // with no first response the chrome has nothing to render, so it retries every few seconds
    retry: (count, error) => !(error instanceof LbError && error.status < 500) && (count < 2 || queryClient.getQueryData(lbKeys.me()) === undefined),
    retryDelay: 3_000,
  }),
  // what changed: polled each minute in view and on focus, for the board in view at the time (api/pulse.ts); a step
  // to another board does not ask again, as the board's own reads have just loaded
  pulse: (board: () => string | null) => queryOptions({ queryKey: lbKeys.pulse(), queryFn: async () => {
      // the answer stores the board it was asked for
      const asked = board()
      return { ...await lbApi.pulse(asked ?? undefined), asked }
    },
    staleTime: 0, refetchInterval: LIVE_MS, refetchOnWindowFocus: true, gcTime: 0 }),
  boards: () => queryOptions({ queryKey: lbKeys.boards(), queryFn: () => lbApi.boards() }),
  live: () => queryOptions({ queryKey: lbKeys.live(), queryFn: () => lbApi.liveRuleset(), staleTime: 5 * 60_000 }),
  activity: (limit: number, from?: number) => queryOptions({ queryKey: lbKeys.activity(limit, from), queryFn: () => lbApi.activity(limit, from) }),
  // a page past the first (or of a filtered list) is read once into the board's list (BoardView), which stores its
  // rows; the cache drops it soon after
  board: (query: BoardQuery) => queryOptions({ queryKey: lbKeys.board(query),
    queryFn: () => opening(query) ? boardPart(query.resonatorId, 'page', FIRST_PAGE, () => lbApi.board(query)) : lbApi.board(query),
    gcTime: opening(query) ? undefined : PASSING_MS }),
  boardStats: (resonatorId: string) => queryOptions({ queryKey: lbKeys.boardStats(resonatorId),
    queryFn: () => boardPart(resonatorId, 'stats', FIRST_PAGE, () => lbApi.boardStats(resonatorId)) }),
  // the last filter's sample stays up while the next one loads, so the dial's radar never blanks
  boardSample: (query: BoardQuery) => queryOptions({ queryKey: lbKeys.boardSample(query),
    queryFn: () => opening({ ...query, limit: FIRST_PAGE }) ? boardPart(query.resonatorId, 'sample', FIRST_PAGE, () => lbApi.boardSample(query)) : lbApi.boardSample(query),
    placeholderData: keepPreviousData }),
  boardCounts: (resonatorId: string) => queryOptions({ queryKey: lbKeys.boardCounts(resonatorId),
    queryFn: () => boardPart(resonatorId, 'counts', FIRST_PAGE, () => lbApi.boardCounts(resonatorId)) }),
  // the strip shows the last pins' places on the same board while a pin or unpin asks again
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) => queryOptions({ queryKey: lbKeys.boardPins(resonatorId, pins),
    queryFn: () => lbApi.boardPins(resonatorId, pins), placeholderData: (last, lastQuery) => lastQuery?.queryKey[2] === resonatorId ? last : undefined }),
  // a build's detail: its scores change only when it is scored again, which invalidates every key
  build: (buildId: string) => queryOptions({ queryKey: lbKeys.build(buildId), queryFn: () => lbApi.build(buildId), staleTime: 5 * 60_000 }),
  cell: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cell(buildId, scenarioId),
    queryFn: () => lbApi.cell(buildId, scenarioId), staleTime: 5 * 60_000, gcTime: HOVER_KEEP_MS }),
  // a cell's 100% and 200% builds: fixed for the ruleset, so a hover reads them once a session
  cellBenchmarks: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cellBenchmarks(buildId, scenarioId),
    queryFn: () => lbApi.cellBenchmarks(buildId, scenarioId), staleTime: 30 * 60_000, gcTime: 30 * 60_000 }),
  player: (who: WhoRef) => queryOptions({ queryKey: lbKeys.player(who),
    queryFn: () => who.uid ? lbApi.player(who.uid) : lbApi.buildPlayer(who.buildId), gcTime: HOVER_KEEP_MS }),
  myProfile: () => queryOptions({ queryKey: lbKeys.myProfile(), queryFn: () => lbApi.myProfile() }),
  // the profiles index, a page at a time from offset 0 until every match is read
  profiles: (query: Omit<ProfilesQuery, 'offset'>) => infiniteQueryOptions({ queryKey: lbKeys.profiles(query),
    queryFn: ({ pageParam }) => lbApi.profiles({ ...query, offset: pageParam }), initialPageParam: 0,
    getNextPageParam: (last) => last.offset + last.rows.length < last.total && last.rows.length ? last.offset + last.rows.length : undefined }),
  playerSocial: (ref: string) => queryOptions({ queryKey: lbKeys.playerSocial(ref), queryFn: () => lbApi.playerSocial(ref), gcTime: HOVER_KEEP_MS }),
  bookmarks: () => queryOptions({ queryKey: lbKeys.bookmarks(), queryFn: () => lbApi.bookmarks() }),
  buildSocial: (buildId: string) => queryOptions({ queryKey: lbKeys.buildSocial(buildId), queryFn: () => lbApi.buildSocial(buildId) }),
  // the pinned feed, keyed per account so another account's feed never shows
  feed: (account: string) => queryOptions({ queryKey: lbKeys.feed(account), queryFn: () => lbApi.feed() }),
  notifications: () => queryOptions({ queryKey: lbKeys.notifications(), queryFn: () => lbApi.notifications(), staleTime: 0 }),
  sanctions: () => queryOptions({ queryKey: lbKeys.sanctions(), queryFn: () => lbApi.sanctions() }),
  blocks: () => queryOptions({ queryKey: lbKeys.blocks(), queryFn: () => lbApi.blocks() }),
  media: () => queryOptions({ queryKey: lbKeys.media(), queryFn: () => lbApi.myMedia() }),
  presets: () => queryOptions({ queryKey: lbKeys.presets(), queryFn: () => lbApi.presets() }),
  staffReports: () => queryOptions({ queryKey: lbKeys.staffList('reports'), queryFn: () => lbApi.staff.reports() }),
  staffUnverified: () => queryOptions({ queryKey: lbKeys.staffList('unverified'), queryFn: () => lbApi.staff.unverified() }),
  staffAppeals: () => queryOptions({ queryKey: lbKeys.staffList('appeals'), queryFn: () => lbApi.staff.appeals() }),
  staffDocuments: () => queryOptions({ queryKey: lbKeys.staffList('documents'), queryFn: () => lbApi.staff.documents() }),
  staffMedia: () => queryOptions({ queryKey: lbKeys.staffList('media'), queryFn: () => lbApi.staff.media() }),
  staffReport: (id: string) => queryOptions({ queryKey: lbKeys.staffReport(id), queryFn: () => lbApi.staff.report(id) }),
  staffBuildCard: (buildId: string) => queryOptions({ queryKey: lbKeys.staffBuildCard(buildId), queryFn: () => lbApi.staff.buildCard(buildId) }),
}

// marks only these keys stale (a write touched them); each region showing one refetches
export const invalidate = (...keys: ReadonlyArray<readonly unknown[]>) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))

// one scored cell's input and splits from the cache, read by an opened build and the kit hovers
export const loadCellDetail = (buildId: string, scenarioId: string) => queryClient.fetchQuery(lbq.cell(buildId, scenarioId))

// the route loader: starts the page shell's reads while its code loads, so the page finds them in flight or done;
// nothing is awaited, so navigation never waits. the loader runs again on every move inside the leaderboard (a board
// step, an opened row's ?build=), so it asks only for what the cache lacks, and the regions refetch their own reads
export function prefetchLb({ params }: { params: Record<string, string | undefined> }): null {
  // render this browser's last data at once; every query below refetches behind it
  restoreLb()
  const ask = (options: { queryKey: readonly unknown[] }) => {
    if (queryClient.getQueryState(options.queryKey)?.data === undefined) void queryClient.prefetchQuery(options as Parameters<typeof queryClient.prefetchQuery>[0])
  }
  // the viewer first: the header and every region that differs by viewer wait on it
  ask(lbq.me())
  ask(lbq.boards())
  ask(lbq.live())
  // prefetch the main page's list before the page code loads
  if (!params['*']) ask(lbq.activity(ACTIVITY_ROWS, activityFrom()))
  return null
}

// marks every leaderboard read stale: regions in view refetch, the rest when next shown
export const invalidateLb = () => queryClient.invalidateQueries({ queryKey: lbKeys.all })

// every read made from one board (its pages, stats, counts, sample and pinned places), or from every board
const BOARD_KINDS = ['board', 'board-stats', 'board-counts', 'board-sample', 'board-pins'] as const
export const boardKeys = (rid?: string): Array<readonly unknown[]> => BOARD_KINDS.map((kind) => rid ? ['lb', kind, rid] : ['lb', kind])

// a card the viewer sent was read or scored: what it can change is the viewer, their profile and standings, the
// uploads, the boards index and, once it names its build, that build's board and pages. other boards and reads stay
export function invalidateSettled(buildId: string | null | undefined) {
  const board = buildId ? buildId.slice(0, buildId.lastIndexOf('-')) : ''
  return invalidate(lbKeys.me(), lbKeys.myProfile(), ['lb', 'activity'], lbKeys.boards(), ['lb', 'feed'], ['lb', 'player'], ['lb', 'profiles'],
    ...(board ? [...boardKeys(board), lbKeys.build(buildId!)] : [])).then(() => buildId ? queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[1] === 'computed' && String(q.queryKey[2]).startsWith(buildId) }) : undefined)
}
