/*
  Author: Runor Ewhro
  description: defines cache keys and fetch options for leaderboard queries.
*/

import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query'
import type { ActivityRowsQuery, BoardQuery, ProfilesQuery, PulseResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { boardQuery, erQuery, NONE, PAGE, type Filter } from '../boardFilter'
import { boardOfPath, type Who } from '../routes'
import { lbApi, LB_API } from './client'
import { appApi } from '@/application/server/api'
import { appKeys, appq, invalidate } from '@/application/server/queries'
import { addFeatureReads, addViewerReads } from '@/application/server/reads'
import { markFresh, setReadVersions } from '@/application/server/client'
import { restoreLb } from './persist'
import { boardPart } from './boardView'

// first unfiltered page from the initial board response
const opening = (q: BoardQuery) => !q.offset && !q.team && !q.weapon && !q.region && q.sequence == null && q.erMin == null && q.erMax == null
  && (q.limit ?? PAGE) === PAGE

// group queries by the second key segment for lbKeys.every
type Kind = 'boards' | 'live' | 'activity' | 'board' | 'board-stats' | 'board-sample' | 'board-counts' | 'board-pins' | 'build' | 'cell'
  | 'cell-benchmarks' | 'cell-compare' | 'player' | 'my-profile' | 'profiles' | 'player-social' | 'bookmarks' | 'build-social' | 'feed'
  | 'presets' | 'staff' | 'pulse' | 'computed'

export const lbKeys = {
  all: ['lb'] as const,
  every: (kind: Kind) => ['lb', kind] as const,
  boards: () => ['lb', 'boards'] as const,
  live: () => ['lb', 'live'] as const,
  activity: (limit: number, from?: number) => ['lb', 'activity', limit, from ?? null] as const,
  // group filtered pages under activity and separate viewers by the who key
  activityRows: (filter: ActivityRowsQuery, who: string) => ['lb', 'activity', 'rows', filter, who] as const,
  board: (query: BoardQuery) => ['lb', 'board', query.resonatorId, query] as const,
  boardOf: (resonatorId: string) => ['lb', 'board', resonatorId] as const,
  // under the board's key, so a board's invalidation covers its Energy Regen lists
  boardEr: (query: BoardQuery) => ['lb', 'board', query.resonatorId, 'er', query] as const,
  boardStats: (resonatorId: string) => ['lb', 'board-stats', resonatorId] as const,
  boardSample: (query: BoardQuery) => ['lb', 'board-sample', query.resonatorId, query] as const,
  boardCounts: (resonatorId: string) => ['lb', 'board-counts', resonatorId] as const,
  boardPins: (resonatorId: string, pins: { uids: string[]; builds: string[] }) => ['lb', 'board-pins', resonatorId, pins] as const,
  build: (buildId: string) => ['lb', 'build', buildId] as const,
  cell: (buildId: string, scenarioId: string) => ['lb', 'cell', buildId, scenarioId] as const,
  cellBenchmarks: (buildId: string, scenarioId: string) => ['lb', 'cell-benchmarks', buildId, scenarioId] as const,
  cellCompare: (buildId: string, scenarioId: string) => ['lb', 'cell-compare', buildId, scenarioId] as const,
  player: (who: Who) => ['lb', 'player', who.slug ? `p:${who.slug}` : who.uid ? `u:${who.uid}` : `b:${who.buildId}`] as const,
  myProfile: () => ['lb', 'my-profile'] as const,
  profiles: (query: Omit<ProfilesQuery, 'offset'>) => ['lb', 'profiles', query] as const,
  playerSocial: (ref: string) => ['lb', 'player-social', ref] as const,
  bookmarks: () => ['lb', 'bookmarks'] as const,
  buildSocial: (buildId: string) => ['lb', 'build-social', buildId] as const,
  feed: (account: string) => ['lb', 'feed', account] as const,
  presets: () => ['lb', 'presets'] as const,
  staff: () => ['lb', 'staff'] as const,
  staffList: (queue: 'reports' | 'unverified' | 'reads' | 'appeals' | 'documents' | 'media') => ['lb', 'staff', queue] as const,
  staffReport: (id: string) => ['lb', 'staff', 'report', id] as const,
  staffBuildSubmission: (buildId: string) => ['lb', 'staff', 'build-card', buildId] as const,
  staffSubmission: (submissionId: string) => ['lb', 'staff', 'card', submissionId] as const,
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

// poll source versions while the page is visible
const LIVE_MS = 60_000

// discard loaded board pages sooner than player and teammate previews
const PASSING_MS = 30_000
const HOVER_KEEP_MS = 5 * 60_000

// refetch changed queries on each poll and poll again on focus
queryClient.setQueryDefaults(lbKeys.all, { refetchOnWindowFocus: false })

// refresh viewer-specific data after account or UID changes
addFeatureReads(lbKeys.all)
addViewerReads(lbKeys.myProfile(), lbKeys.every('feed'))

// attach the last known source versions to each read, including player details for board rows
setReadVersions(LB_API, (path) => {
  const pulse = queryClient.getQueryData<PulseResponse & { asked: string | null }>(lbKeys.pulse())
  if (!pulse || path.startsWith('/pulse')) return undefined
  if (path === '/boards' || path.startsWith('/boards?') || path.startsWith('/rulesets/')) return `${pulse.live}.${pulse.boards}`
  // a cell's 100% and 200% builds are fixed for the ruleset
  if (/\/cells\/[^/]+\/(benchmarks|compare)/.test(path)) return pulse.live
  const board = /^\/boards\/(\d+)/.exec(path)?.[1]
  if (board) return `${pulse.live}.${pulse.asked === board && pulse.board != null ? `b${pulse.board}` : pulse.boards}.${pulse.people}`
  return `${pulse.live}.${pulse.boards}.${pulse.activity}.${pulse.people}`
})

export const lbq = {
  // poll the active board each minute while visible and on focus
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
  // release cached pages after BoardView copies their rows
  board: (query: BoardQuery) => queryOptions({ queryKey: lbKeys.board(query),
    queryFn: () => opening(query) ? boardPart(query.resonatorId, 'page', PAGE, () => lbApi.board(query)) : lbApi.board(query),
    gcTime: opening(query) ? undefined : PASSING_MS }),
  // a board's builds in an Energy Regen range, a page at a time from each page's cursor
  boardEr: (resonatorId: string, filter: Filter) => infiniteQueryOptions({ queryKey: lbKeys.boardEr(erQuery(resonatorId, filter)),
    queryFn: ({ pageParam }) => lbApi.board(erQuery(resonatorId, filter, pageParam)), initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined, gcTime: PASSING_MS }),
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
  // invalidate build details after scoring
  build: (buildId: string) => queryOptions({ queryKey: lbKeys.build(buildId), queryFn: () => lbApi.build(buildId), staleTime: 5 * 60_000 }),
  cell: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cell(buildId, scenarioId),
    queryFn: () => lbApi.cell(buildId, scenarioId), staleTime: 5 * 60_000, gcTime: HOVER_KEEP_MS }),
  // a cell's 100% and 200% builds, fixed for the ruleset, so hovers read them once a session
  cellBenchmarks: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cellBenchmarks(buildId, scenarioId),
    queryFn: () => lbApi.cellBenchmarks(buildId, scenarioId), staleTime: 30 * 60_000, gcTime: 30 * 60_000 }),
  cellCompare: (buildId: string, scenarioId: string) => queryOptions({ queryKey: lbKeys.cellCompare(buildId, scenarioId),
    queryFn: () => lbApi.cellCompare(buildId, scenarioId), staleTime: 30 * 60_000, gcTime: 30 * 60_000 }),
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
  presets: () => queryOptions({ queryKey: lbKeys.presets(), queryFn: () => lbApi.presets() }),
  // poll staff queues each minute while shown, because other players and staff change them
  staffReports: () => queryOptions({ queryKey: lbKeys.staffList('reports'), queryFn: () => lbApi.staff.reports(), refetchInterval: LIVE_MS }),
  staffUnverified: () => queryOptions({ queryKey: lbKeys.staffList('unverified'), queryFn: () => lbApi.staff.unverified(), refetchInterval: LIVE_MS }),
  staffReads: () => queryOptions({ queryKey: lbKeys.staffList('reads'), queryFn: () => lbApi.staff.reads(), refetchInterval: LIVE_MS }),
  staffAppeals: () => queryOptions({ queryKey: lbKeys.staffList('appeals'), queryFn: () => appApi.staff.appeals(), refetchInterval: LIVE_MS }),
  staffDocuments: () => queryOptions({ queryKey: lbKeys.staffList('documents'), queryFn: () => appApi.staff.documents(), refetchInterval: LIVE_MS }),
  staffMedia: () => queryOptions({ queryKey: lbKeys.staffList('media'), queryFn: () => appApi.staff.media(), refetchInterval: LIVE_MS }),
  staffReport: (id: string) => queryOptions({ queryKey: lbKeys.staffReport(id), queryFn: () => lbApi.staff.report(id), refetchInterval: LIVE_MS }),
  staffBuildSubmission: (buildId: string) => queryOptions({ queryKey: lbKeys.staffBuildSubmission(buildId), queryFn: () => lbApi.staff.buildSubmission(buildId) }),
}

// invalidate the affected keys after a write
export { invalidate }

// one scored cell's input and splits from the cache, read by an opened build and the kit hovers
export const loadCellDetail = (buildId: string, scenarioId: string) => queryClient.fetchQuery(lbq.cell(buildId, scenarioId))

// request missing page data in parallel with route loading without blocking navigation
export function prefetchLb({ params }: { params: Record<string, string | undefined> }): null {
  // restore cached data while refreshing queries
  restoreLb()
  const ask = (options: { queryKey: readonly unknown[] }) => {
    if (queryClient.getQueryState(options.queryKey)?.data === undefined) void queryClient.prefetchQuery(options as Parameters<typeof queryClient.prefetchQuery>[0])
  }
  // the viewer first, because the header and every viewer-dependent region wait for it
  ask(appq.me())
  ask(lbq.boards())
  ask(lbq.live())
  // prefetch the list during route loading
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

// match pages, statistics, counts, samples and pinned ranks for one board or all boards
const BOARD_KINDS = ['board', 'board-stats', 'board-counts', 'board-sample', 'board-pins'] as const satisfies readonly Kind[]
export const boardKeys = (rid?: string): Array<readonly unknown[]> => BOARD_KINDS.map((kind) => rid ? [...lbKeys.every(kind), rid] : lbKeys.every(kind))

// refresh the viewer, standings, activity and any board affected by the submission
export function invalidateSettled(buildId: string | null | undefined) {
  markFresh()
  const board = buildId ? buildId.slice(0, buildId.lastIndexOf('-')) : ''
  return invalidate(appKeys.me(), lbKeys.myProfile(), lbKeys.every('activity'), lbKeys.boards(), lbKeys.every('feed'), lbKeys.every('player'), lbKeys.every('profiles'),
    ...(board ? [...boardKeys(board), lbKeys.build(buildId!)] : [])).then(() => buildId ? queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[1] === 'computed' && String(q.queryKey[2]).startsWith(buildId) }) : undefined)
}
