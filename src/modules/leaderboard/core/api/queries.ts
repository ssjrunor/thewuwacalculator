/*
  Author: Runor Ewhro
  description: the leaderboard's query keys (lbKeys) and fetch options (lbq). every key starts with ['lb'], so a
               viewer change invalidates all of them at once.
*/

import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { ActivityRowsQuery, BoardQuery, MeResponse, ProfilesQuery, PulseResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { boardQuery, NONE, PAGE } from '../boardFilter'
import { boardOfPath, type Who } from '../routes'
import { LbError, lbApi, markFresh, setReadVersions } from './client'
import { restoreLb } from './persist'
import { boardPart } from './boardView'

// a board's own unfiltered first page, one of its opening reads (core/api/boardView.ts)
const opening = (q: BoardQuery) => !q.offset && !q.team && !q.weapon && !q.region && q.sequence == null && q.erMin == null && q.erMax == null
  && (q.limit ?? PAGE) === PAGE

// the kinds of read, as the second part of every key: `lbKeys.every(kind)` names all reads of one kind
type Kind = 'me' | 'boards' | 'live' | 'activity' | 'board' | 'board-stats' | 'board-sample' | 'board-counts' | 'board-pins' | 'build' | 'cell'
  | 'cell-benchmarks' | 'player' | 'my-profile' | 'profiles' | 'player-social' | 'bookmarks' | 'build-social' | 'feed' | 'notifications'
  | 'sanctions' | 'blocks' | 'media' | 'presets' | 'staff' | 'pulse' | 'computed'

export const lbKeys = {
  all: ['lb'] as const,
  every: (kind: Kind) => ['lb', kind] as const,
  me: () => ['lb', 'me'] as const,
  boards: () => ['lb', 'boards'] as const,
  live: () => ['lb', 'live'] as const,
  activity: (limit: number, from?: number) => ['lb', 'activity', limit, from ?? null] as const,
  // under 'activity', so a refresh of the activity page includes its filtered pages; `who` keys the viewer's own list.
  // the filter's cursor is the first page's start
  activityRows: (filter: ActivityRowsQuery, who: string) => ['lb', 'activity', 'rows', filter, who] as const,
  board: (query: BoardQuery) => ['lb', 'board', query.resonatorId, query] as const,
  boardOf: (resonatorId: string) => ['lb', 'board', resonatorId] as const,
  boardStats: (resonatorId: string) => ['lb', 'board-stats', resonatorId] as const,
  boardSample: (query: BoardQuery) => ['lb', 'board-sample', query.resonatorId, query] as const,
  boardCounts: (resonatorId: string) => ['lb', 'board-counts', resonatorId] as const,
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) => ['lb', 'board-pins', resonatorId, pins] as const,
  build: (buildId: string) => ['lb', 'build', buildId] as const,
  cell: (buildId: string, scenarioId: string) => ['lb', 'cell', buildId, scenarioId] as const,
  cellBenchmarks: (buildId: string, scenarioId: string) => ['lb', 'cell-benchmarks', buildId, scenarioId] as const,
  player: (who: Who) => ['lb', 'player', who.slug ? `p:${who.slug}` : who.uid ? `u:${who.uid}` : `b:${who.buildId}`] as const,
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
  // computed in the page from reads (an opened build's card); the key starts with its build's id
  computed: (key: string) => ['lb', 'computed', key] as const,
}

// rows the activity page lists
export const ACTIVITY_ROWS = 200

// number of local days in the activity strip, ending today
export const ACTIVITY_DAYS = 15

// the strip's first local midnight, where the activity page's per-board counts start
export function activityFrom(now = new Date()): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (ACTIVITY_DAYS - 1)).getTime()
}

// the interval of the page's version poll (lbq.pulse, paused while the tab is hidden), which refetches the reads with
// changed sources (core/api/pulse.ts)
const LIVE_MS = 60_000

// how long an unused read stays cached: briefly for a board's later pages, whose rows are in the board's list, and
// longer for a hover card's reads (a player, a teammate's cell)
const PASSING_MS = 30_000
const HOVER_KEEP_MS = 5 * 60_000

// leaderboard reads refetch when the pulse reports a changed source; the pulse and the viewer (/me) also refetch on
// focus
queryClient.setQueryDefaults(lbKeys.all, { refetchOnWindowFocus: false })

// the version of a read's inputs from the last pulse (none before the first), sent with the read (client.ts
// setReadVersions): the boards' for the boards index and the ruleset; the board's own, once polled, and names and
// looks for a board's reads; and all of them for every other read (uploads, profiles, builds)
setReadVersions((path) => {
  const pulse = queryClient.getQueryData<PulseResponse & { asked: string | null }>(lbKeys.pulse())
  if (!pulse || path.startsWith('/pulse')) return undefined
  if (path === '/boards' || path.startsWith('/boards?') || path.startsWith('/rulesets/')) return `${pulse.live}.${pulse.boards}`
  // a cell's 100% and 200% builds are fixed for the ruleset
  if (/\/cells\/[^/]+\/benchmarks/.test(path)) return pulse.live
  const board = /^\/boards\/(\d+)/.exec(path)?.[1]
  if (board) return `${pulse.live}.${pulse.asked === board && pulse.board != null ? `b${pulse.board}` : pulse.boards}.${pulse.people}`
  return `${pulse.live}.${pulse.boards}.${pulse.activity}.${pulse.people}`
})

export const lbq = {
  // the signed-in viewer: null only after a 401, which means signed out; other failures retry
  me: () => queryOptions({
    queryKey: lbKeys.me(),
    queryFn: (): Promise<MeResponse | null> => lbApi.me().catch((error: unknown) => {
      if (error instanceof LbError && error.status === 401) return null
      throw error
    }),
    staleTime: 0,
    refetchOnWindowFocus: true,
    // without a first response, retry every few seconds, because the chrome has nothing to render
    retry: (count, error) => !(error instanceof LbError && error.status < 500) && (count < 2 || queryClient.getQueryData(lbKeys.me()) === undefined),
    retryDelay: 3_000,
  }),
  // the versions, polled each minute in view and on focus for the board in view (core/api/pulse.ts); a step to another
  // board does not poll, because the board's own reads just loaded
  pulse: (board: () => string | null) => queryOptions({ queryKey: lbKeys.pulse(), queryFn: async () => {
      // the response with its board id
      const asked = board()
      return { ...await lbApi.pulse(asked ?? undefined), asked }
    },
    staleTime: 0, refetchInterval: LIVE_MS, refetchOnWindowFocus: true, gcTime: 0 }),
  boards: () => queryOptions({ queryKey: lbKeys.boards(), queryFn: () => lbApi.boards() }),
  live: () => queryOptions({ queryKey: lbKeys.live(), queryFn: () => lbApi.liveRuleset(), staleTime: 5 * 60_000 }),
  activity: (limit: number, from?: number) => queryOptions({ queryKey: lbKeys.activity(limit, from), queryFn: () => lbApi.activity(limit, from) }),
  activityRows: (filter: ActivityRowsQuery, who: string) => infiniteQueryOptions({ queryKey: lbKeys.activityRows(filter, who),
    queryFn: ({ pageParam }) => lbApi.activityRows({ ...filter, cursor: pageParam }), initialPageParam: filter.cursor,
    getNextPageParam: (last) => last.next ?? undefined }),
  // a page past the first (or of a filtered list) is read once into the board's list (BoardView), which stores its
  // rows, so the cache drops it soon after
  board: (query: BoardQuery) => queryOptions({ queryKey: lbKeys.board(query),
    queryFn: () => opening(query) ? boardPart(query.resonatorId, 'page', PAGE, () => lbApi.board(query)) : lbApi.board(query),
    gcTime: opening(query) ? undefined : PASSING_MS }),
  boardStats: (resonatorId: string) => queryOptions({ queryKey: lbKeys.boardStats(resonatorId),
    queryFn: () => boardPart(resonatorId, 'stats', PAGE, () => lbApi.boardStats(resonatorId)) }),
  // show the last filter's sample while the next one loads, so the radar stays drawn
  boardSample: (query: BoardQuery) => queryOptions({ queryKey: lbKeys.boardSample(query),
    queryFn: () => opening({ ...query, limit: PAGE }) ? boardPart(query.resonatorId, 'sample', PAGE, () => lbApi.boardSample(query)) : lbApi.boardSample(query),
    placeholderData: keepPreviousData }),
  boardCounts: (resonatorId: string) => queryOptions({ queryKey: lbKeys.boardCounts(resonatorId),
    queryFn: () => boardPart(resonatorId, 'counts', PAGE, () => lbApi.boardCounts(resonatorId)) }),
  // show the last pins' places on the same board while a pin or unpin refetches
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) => queryOptions({ queryKey: lbKeys.boardPins(resonatorId, pins),
    queryFn: () => lbApi.boardPins(resonatorId, pins), placeholderData: (last, lastQuery) => lastQuery?.queryKey[2] === resonatorId ? last : undefined }),
  // a build's detail; scores change only when it is scored again, which invalidates every key
  build: (buildId: string) => queryOptions({ queryKey: lbKeys.build(buildId), queryFn: () => lbApi.build(buildId), staleTime: 5 * 60_000 }),
  cell: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cell(buildId, scenarioId),
    queryFn: () => lbApi.cell(buildId, scenarioId), staleTime: 5 * 60_000, gcTime: HOVER_KEEP_MS }),
  // a cell's 100% and 200% builds, fixed for the ruleset, so hovers read them once a session
  cellBenchmarks: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cellBenchmarks(buildId, scenarioId),
    queryFn: () => lbApi.cellBenchmarks(buildId, scenarioId), staleTime: 30 * 60_000, gcTime: 30 * 60_000 }),
  player: (who: Who) => queryOptions({ queryKey: lbKeys.player(who),
    queryFn: () => who.slug ? lbApi.personPlayer(who.slug) : who.uid ? lbApi.player(who.uid) : lbApi.buildPlayer(who.buildId), gcTime: HOVER_KEEP_MS }),
  myProfile: () => queryOptions({ queryKey: lbKeys.myProfile(), queryFn: () => lbApi.myProfile() }),
  // the profiles index, a page at a time from offset 0 until every match is read
  profiles: (query: Omit<ProfilesQuery, 'offset'>) => infiniteQueryOptions({ queryKey: lbKeys.profiles(query),
    queryFn: ({ pageParam }) => lbApi.profiles({ ...query, offset: pageParam }), initialPageParam: 0,
    getNextPageParam: (last) => last.offset + last.rows.length < last.total && last.rows.length ? last.offset + last.rows.length : undefined }),
  playerSocial: (ref: string) => queryOptions({ queryKey: lbKeys.playerSocial(ref), queryFn: () => lbApi.playerSocial(ref), gcTime: HOVER_KEEP_MS }),
  bookmarks: () => queryOptions({ queryKey: lbKeys.bookmarks(), queryFn: () => lbApi.bookmarks() }),
  buildSocial: (buildId: string) => queryOptions({ queryKey: lbKeys.buildSocial(buildId), queryFn: () => lbApi.buildSocial(buildId) }),
  // the pinned feed, keyed per account
  feed: (account: string) => queryOptions({ queryKey: lbKeys.feed(account), queryFn: () => lbApi.feed() }),
  notifications: () => queryOptions({ queryKey: lbKeys.notifications(), queryFn: () => lbApi.notifications(), staleTime: 0 }),
  sanctions: () => queryOptions({ queryKey: lbKeys.sanctions(), queryFn: () => lbApi.sanctions() }),
  blocks: () => queryOptions({ queryKey: lbKeys.blocks(), queryFn: () => lbApi.blocks() }),
  // poll an image under review each minute until staff decide it
  media: () => queryOptions({ queryKey: lbKeys.media(), queryFn: () => lbApi.myMedia(),
    refetchInterval: (query) => query.state.data?.media.some((m) => m.status === 'pending') ? LIVE_MS : false }),
  presets: () => queryOptions({ queryKey: lbKeys.presets(), queryFn: () => lbApi.presets() }),
  // poll staff queues each minute while shown, because other players and staff change them
  staffReports: () => queryOptions({ queryKey: lbKeys.staffList('reports'), queryFn: () => lbApi.staff.reports(), refetchInterval: LIVE_MS }),
  staffUnverified: () => queryOptions({ queryKey: lbKeys.staffList('unverified'), queryFn: () => lbApi.staff.unverified(), refetchInterval: LIVE_MS }),
  staffAppeals: () => queryOptions({ queryKey: lbKeys.staffList('appeals'), queryFn: () => lbApi.staff.appeals(), refetchInterval: LIVE_MS }),
  staffDocuments: () => queryOptions({ queryKey: lbKeys.staffList('documents'), queryFn: () => lbApi.staff.documents(), refetchInterval: LIVE_MS }),
  staffMedia: () => queryOptions({ queryKey: lbKeys.staffList('media'), queryFn: () => lbApi.staff.media(), refetchInterval: LIVE_MS }),
  staffReport: (id: string) => queryOptions({ queryKey: lbKeys.staffReport(id), queryFn: () => lbApi.staff.report(id), refetchInterval: LIVE_MS }),
  staffBuildCard: (buildId: string) => queryOptions({ queryKey: lbKeys.staffBuildCard(buildId), queryFn: () => lbApi.staff.buildCard(buildId) }),
}

// mark only these keys stale after a write; visible regions that read them refetch
export const invalidate = (...keys: ReadonlyArray<readonly unknown[]>) =>
  Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))

// one scored cell's input and splits from the cache, read by an opened build and the kit hovers
export const loadCellDetail = (buildId: string, scenarioId: string) => queryClient.fetchQuery(lbq.cell(buildId, scenarioId))

// the route loader: starts the page shell's reads in parallel with its code, without awaiting them, so navigation is
// not delayed. it runs on every navigation inside the leaderboard (a board step, an opened row's ?build=) and
// requests only what the cache lacks
export function prefetchLb({ params }: { params: Record<string, string | undefined> }): null {
  // render this browser's last data at once while every query below refetches
  restoreLb()
  const ask = (options: { queryKey: readonly unknown[] }) => {
    if (queryClient.getQueryState(options.queryKey)?.data === undefined) void queryClient.prefetchQuery(options as Parameters<typeof queryClient.prefetchQuery>[0])
  }
  // the viewer first, because the header and every viewer-dependent region wait for it
  ask(lbq.me())
  ask(lbq.boards())
  ask(lbq.live())
  // prefetch the main page's list before the page code loads
  if (!params['*']) ask(lbq.activity(ACTIVITY_ROWS, activityFrom()))
  // a board's unfiltered opening reads (BoardView), requested together to share one /view
  const board = params['*'] ? boardOfPath(params['*'].split('/')[0]) : null
  if (board) {
    ask(lbq.board(boardQuery(board, NONE, 0)))
    ask(lbq.boardStats(board))
    ask(lbq.boardCounts(board))
    ask(lbq.boardSample({ resonatorId: board }))
  }
  return null
}

// marks every leaderboard read stale: visible regions refetch at once, the rest when next shown
export const invalidateLb = () => queryClient.invalidateQueries({ queryKey: lbKeys.all })

// every read made from one board (its pages, stats, counts, sample and pinned places), or from every board
const BOARD_KINDS = ['board', 'board-stats', 'board-counts', 'board-sample', 'board-pins'] as const satisfies readonly Kind[]
export const boardKeys = (rid?: string): Array<readonly unknown[]> => BOARD_KINDS.map((kind) => rid ? [...lbKeys.every(kind), rid] : lbKeys.every(kind))

// the reads changed by a settled card: the viewer, their profile and standings, the uploads, the boards index and,
// with a build, that build's board and pages
export function invalidateSettled(buildId: string | null | undefined) {
  markFresh()
  const board = buildId ? buildId.slice(0, buildId.lastIndexOf('-')) : ''
  return invalidate(lbKeys.me(), lbKeys.myProfile(), lbKeys.every('activity'), lbKeys.boards(), lbKeys.every('feed'), lbKeys.every('player'), lbKeys.every('profiles'),
    ...(board ? [...boardKeys(board), lbKeys.build(buildId!)] : [])).then(() => buildId ? queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[1] === 'computed' && String(q.queryKey[2]).startsWith(buildId) }) : undefined)
}
