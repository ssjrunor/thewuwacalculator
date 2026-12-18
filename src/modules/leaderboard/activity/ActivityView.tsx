/*
  Author: Runor Ewhro
  description: the leaderboard activity page: daily upload counts and recent uploads.
*/

import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import type { ActivityRow } from '@/domain/leaderboard/api'
import { ACTIVITY_ROWS, activityFrom, lbq } from '../core/api/queries'
import { errorText, noRuleset } from '../core/errors'
import { grp, playerName, agoLong, dayKey, dayLabel, entries, hm, plural } from '../core/text'
import { resName } from '../core/game'
import { usePins } from '../viewer/pins'
import { BuildHead, type RowOpts } from '../build/cells'
import { BuildRow } from '../build/BuildRow'
import { useScope } from '../core/scope'
import { useLbPref } from '../viewer/prefs'
import { BoardRef, PlayerRef } from '../core/ui/Ref'
import { fromActivity, type Row } from '../core/rows'
import { scroller, coversOf, scrollUnder, underBars, useDebounced, useScrollFrame } from '../core/dom'
import { seeRows } from '../core/seen'
import { useOpen } from '../viewer/open'
import { PageTitle } from '../core/ui/PageHead'
import { ownsPlayer } from '../viewer/session'
import { activityFilter, KINDS, PAGE } from './filter'
import { daysOf } from './days'
import { Strip } from './Strip'

const LIMIT = ACTIVITY_ROWS
const cursorOf = (x: ActivityRow) => `${x.at}.${x.buildId}`

// an upload and its row; an upload not listed on its board is unranked
interface Item { row: ActivityRow; x: Row }

// a row's first cell (its time, and whether it reached #1), created once per row for stable props
const leads = new WeakMap<Row, RowOpts>()
function leadOf(x: Row): RowOpts {
  let o = leads.get(x)
  if (!o) { o = { lead: { kind: x.rank === 1 ? 'top' : 'up', text: hm(x.at) }, res: true }; leads.set(x, o) }
  return o
}

export function ActivityView() {
  const { me, boards } = useScope()
  const pins = usePins()
  // refetch each minute in view while showing the last data, because other players' uploads appear here. the per-board
  // counts cover the strip's days, and the key changes at local midnight with the strip
  const from = activityFrom()
  const activity = useQuery({ ...lbq.activity(LIMIT, from), placeholderData: keepPreviousData })
  const data = activity.data ?? null
  const error = activity.error
  const [params] = useSearchParams()
  // the remembered kind, unless the address sets one (the Pinned list links here with ?kind=pins)
  const [kind, setKind] = useLbPref('activity', 'kind')
  const asked = KINDS.find(([k]) => k && k === params.get('kind'))?.[0]
  useLayoutEffect(() => { if (asked) setKind(asked) }, [asked, setKind])
  const [cur, setCur] = useState<string | null>(null)
  const [day, setDay] = useState<string | null>(null)
  const [q, setQ] = useState('')
  // the search waits for a pause in typing before its request
  const term = useDebounced(q.trim().toLowerCase(), 250)
  // the unfiltered list starts with the newest entries in the strip's response, and this requests older pages
  const [more, setMore] = useState(false)
  const [open, setOpen, toggle] = useOpen()
  const rows = useMemo(() => data?.rows ?? [], [data])

  const days = useMemo(() => daysOf(data?.slots ?? rows.map((x) => ({ at: x.at, entries: 1, tops: x.rank === 1 ? 1 : 0 })), rows, (x) => ownsPlayer(me, x)),
    [data, rows, me])
  const total = days.reduce((n, d) => n + d.entries, 0)

  // the server filters every recent upload, a page at a time
  const filtered = Boolean(day || kind || term)
  const dayT = day ? days.find((d) => d.key === day)?.t ?? null : null
  const filter = useMemo(() => activityFilter({ dayT, kind, pins, term, boards: boards?.boards ?? [] }), [dayT, kind, pins, term, boards])
  const last = rows.length >= LIMIT ? rows[rows.length - 1] : null
  const ask = filtered ? filter : { limit: PAGE, cursor: last ? cursorOf(last) : undefined }
  const pages = useInfiniteQuery({ ...lbq.activityRows(ask, kind === 'mine' ? (me?.uids.map((u) => u.uid).join(',') ?? '') : ''),
    enabled: filtered || (more && !!last), placeholderData: keepPreviousData })
  const stale = filtered && pages.isPlaceholderData

  const items = useMemo<Item[]>(() => {
    // an entry's board size can lag behind the index, which is updated first
    const totals = new Map((boards?.boards ?? []).map((b) => [b.resonatorId, b.total]))
    const extra = pages.data?.pages.flatMap((p) => p.rows) ?? []
    const list = filtered ? extra : more ? [...rows, ...extra] : rows
    const seen = new Set<string>()
    return list.flatMap((row) => {
      if (seen.has(row.buildId)) return []
      seen.add(row.buildId)
      const x = fromActivity(row)
      return [{ row, x: { ...x, total: Math.max(x.total, totals.get(x.resonatorId) ?? 0) } }]
    })
  }, [rows, pages.data, filtered, more, boards])
  useEffect(() => seeRows(items.map((it) => it.x)), [items])
  const visible = items
  const hasMore = filtered || more ? pages.hasNextPage : !!last
  const loadMore = () => { if (filtered || more) void pages.fetchNextPage(); else setMore(true) }
  const groups: Array<{ key: string; t: number; rows: Item[] }> = []
  for (const it of visible) {
    const key = dayKey(it.row.at)
    if (groups[groups.length - 1]?.key !== key) groups.push({ key, t: it.row.at, rows: [] })
    groups[groups.length - 1].rows.push(it)
  }

  // scroll to a day's entries, under the sticky bars; a day older than the loaded entries is applied as a filter
  const goDay = (key: string) => {
    const el = scroller()?.querySelector<HTMLElement>(`.feed [data-day="${key}"]`)
    if (!el || day) { setDay((d) => d === key ? null : key); setOpen(null); return }
    scrollUnder(el)
  }
  // the day at the top of the list, for the bar's strip: the last day whose header has passed the bottom of the bars
  useScrollFrame(() => {
    const s = scroller(), feed = s?.querySelector<HTMLElement>('.feed')
    if (!s || !feed) return
    const line = underBars(coversOf(feed, s), s) + 48
    let at: string | null = null
    for (const el of feed.querySelectorAll<HTMLElement>('[data-day]')) { if (el.getBoundingClientRect().top <= line) at = el.dataset.day ?? null; else break }
    setCur((c) => c === at ? c : at)
  }, [data])
  const dmx = Math.max(1, ...days.map((d) => d.entries))
  const curDay = days.find((d) => d.key === (cur ?? groups[0]?.key)) ?? null

  const latest = rows[0] ?? null
  // every upload over the strip's days, per board, loaded or not, equal to the header's count
  const counts = data?.boards.counts ?? []
  const most = Math.max(0, ...counts.map((b) => b.entries))
  const busiest = counts.filter((b) => b.entries === most).sort((a, b) => resName(a.resonatorId).localeCompare(resName(b.resonatorId)))
  const busy = most ? busiest[0] : null
  // a day's loaded rows against its count on the strip, since the oldest loaded day is often only partly loaded
  const dayCount = (key: string, shown: number) => {
    const all = days.find((d) => d.key === key)?.entries ?? 0
    return !kind && !term && all > shown ? `${shown} of ${entries(all)}` : entries(shown)
  }
  const clear = () => { setKind(''); setDay(null); setQ('') }
  let n = 0

  return (
    <main className="lpage av">
      <section className="av-top">
        <PageTitle over="Leaderboard" title="Latest activity"
          read={data ? `${plural(data.builds.ranked + data.builds.unranked, 'build')}: ${grp(data.builds.ranked)} ranked, ${grp(data.builds.unranked)} unranked` : null} />
        {latest ? (
          <div className="av-cells">
            <div><span>Last upload</span><b>{agoLong(latest.at)}</b><em><PlayerRef who={latest}>{playerName(latest)}</PlayerRef> on <BoardRef id={latest.resonatorId}>{resName(latest.resonatorId)}</BoardRef></em></div>
            {busy ? <div><span>Busiest board</span><b><BoardRef id={busy.resonatorId}>{resName(busy.resonatorId)}</BoardRef></b>
              <em>{entries(busy.entries)}{busiest.length > 1 ? `, tied with ${busiest.length - 1}` : ''}</em></div> : null}
          </div>
        ) : null}
      </section>

      {data && total ? <Strip days={days} day={day} onDay={goDay} /> : null}

      <div className="av-bar">
        <div className="flt">{KINDS.map(([key, label]) => <button key={key} className={kind === key ? 'on' : ''} onClick={() => { setKind(key); setOpen(null) }}>{label}</button>)}</div>
        {day ? <span className="chip">{dayLabel(days.find((d) => d.key === day)?.t ?? Date.now())}<i role="button" aria-label="Show every day" onClick={() => setDay(null)}>×</i></span> : null}
        <span className="k-read">{entries(visible.length)}{hasMore ? '+' : ''}</span><span className="sp" />
        {data && total && !day ? <>
          <div className="bdays" role="group" aria-label="Go to a day">{days.map((d) => (
            <button key={d.key} className={curDay?.key === d.key ? 'on' : ''} disabled={!d.entries} onClick={() => goDay(d.key)}
              title={`${dayLabel(d.t)}: ${entries(d.entries)}`}
              style={{ '--a': d.entries ? (10 + 50 * Math.sqrt(d.entries / dmx)).toFixed(1) : 4 } as CSSProperties} />
          ))}</div>
          <span className="k-read bday">{curDay ? dayLabel(curDay.t) : ''}</span>
        </> : null}
        <label className="fld"><Search size={12} strokeWidth={2.4} /><input value={q} onChange={(event) => setQ(event.target.value)} placeholder="filter by player or resonator" autoComplete="off" aria-label="filter by player or resonator" /></label>
      </div>

      <BuildHead o={{ lead: { kind: 'up', text: '' }, res: true }} />
      <div className={`feed${stale ? ' stale' : ''}`}>
        {error && !data ? <div className="empty">{noRuleset(error) ? "no boards yet, scoring hasn't started" : errorText(error)}</div>
          : !data || (filtered && !pages.data) ? <div className="empty">{filtered && pages.error ? errorText(pages.error) : 'loading...'}</div>
          : groups.length ? groups.map((g) => (
            <div key={g.key} data-day={g.key}>
              <div className="day"><b>{dayLabel(g.t)}</b><span>{dayCount(g.key, g.rows.length)}</span><i /></div>
              {g.rows.map(({ x }) => (
                <BuildRow key={x.buildId} x={x} i={n++} open={open === x.buildId} onToggle={toggle} o={leadOf(x)} />))}
            </div>
          ))
          : <div className="empty">{day && !kind && !term ? <>quiet day, no entries. <button onClick={() => setDay(null)}>Show every day</button></>
            : filtered ? <>no matches. <button onClick={clear}>Clear filters</button></> : 'no uploads yet. yours could be the first!'}</div>}
      </div>
      {groups.length && hasMore ? <div className="foot"><button disabled={pages.isFetching} onClick={loadMore}>{pages.isFetching ? 'loading...' : 'Load more'}</button></div> : null}
    </main>
  )
}
