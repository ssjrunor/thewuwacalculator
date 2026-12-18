/*
  Author: Runor Ewhro
  description: the profiles index: every uid with a public profile, sorted, filtered and searched on the service.
*/

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useDebounced } from '../core/dom'
import { profilesQuery } from './query'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, Search } from 'lucide-react'
import type { ProfileSort } from '@/domain/leaderboard/api'
import { lbq } from '../core/api/queries'
import { ownsPlayer } from '../viewer/session'
import { plural } from '../core/text'
import { SERVERS, SERVER_INK } from '../core/game'
import { useScope } from '../core/scope'
import { useLbPref } from '../viewer/prefs'
import { PageTitle } from '../core/ui/PageHead'
import { ProfileRow } from '../people/ProfileRow'

const SORTS: Array<[ProfileSort, string]> = [['upload', 'Last upload'], ['age', 'Profile age'], ['builds', 'Builds'], ['name', 'Name']]
// the delay after typing before the search is sent
const TYPE_MS = 220

export function ProfilesView() {
  const { me, mine, boards } = useScope()
  const [sort, setSort] = useLbPref('profiles', 'sort')
  const [reverse, setReverse] = useLbPref('profiles', 'reverse')
  const [region, setRegion] = useLbPref('profiles', 'region')
  const [typed, setTyped] = useState('')
  const q = useDebounced(typed.trim(), TYPE_MS)

  const read = useInfiniteQuery({ ...lbq.profiles(profilesQuery({ sort, reverse, region }, q)), placeholderData: keepPreviousData })
  const rows = read.data?.pages.flatMap((page) => page.rows) ?? []
  const shown = read.data?.pages[0]?.total ?? null

  // load the next page near the list's end
  const end = useRef<HTMLDivElement>(null)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = read
  useEffect(() => {
    const el = end.current
    if (!el || !hasNextPage) return
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !isFetchingNextPage) void fetchNextPage()
    }, { rootMargin: '900px 0px' })
    seen.observe(el)
    return () => seen.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  // selecting the current order reverses it
  const order = (key: ProfileSort) => {
    if (key === sort) setReverse((r) => !r)
    else { setSort(key); setReverse(false) }
  }
  const mineIds = new Set(mine?.builds.map((b) => b.buildId) ?? [])
  const clear = () => { setRegion(''); setTyped('') }

  return (
    <main className="lpage tp pix">
      <section className="tp-top">
        <PageTitle over="Leaderboards" title="Profiles" read={boards?.profiles != null ? plural(boards.profiles, 'profile') : null} />
      </section>
      <div className="av-bar">
        <div className="flt"><span>Sort</span>{SORTS.map(([key, label]) => (
          <button key={key} className={sort === key ? 'on' : ''} onClick={() => order(key)}
            aria-label={sort === key ? `${label}, ${reverse ? 'reversed' : 'usual order'}` : label}>
            {label}{sort === key ? reverse ? <ChevronUp size={10} strokeWidth={2.6} /> : <ChevronDown size={10} strokeWidth={2.6} /> : null}
          </button>))}</div>
        <div className="flt pix-sv"><span>Server</span>
          <button className={region ? '' : 'on'} onClick={() => setRegion('')}>All</button>
          {Object.entries(SERVERS).map(([digit, server]) => (
            <button key={digit} className={`rg${region === digit ? ' on' : ''}`} title={server.name} style={{ '--rc': SERVER_INK[digit] } as CSSProperties}
              onClick={() => setRegion(digit)}>{server.code}</button>))}
        </div>
        <span className="k-read">{shown != null ? `${shown.toLocaleString('en-US')} shown` : ''}</span><span className="sp" />
        <label className="fld"><Search size={12} strokeWidth={2.4} /><input value={typed} onChange={(event) => setTyped(event.target.value)}
          placeholder="filter by name or UID" autoComplete="off" aria-label="filter by name or UID" /></label>
      </div>
      <div className={`pix-list${read.isPlaceholderData ? ' wait' : ''}`}>
        {read.isError && !rows.length ? <div className="empty">profiles didn't load. <button onClick={() => void read.refetch()}>Try again</button></div>
          : !read.data ? <div className="empty">loading...</div>
          : rows.length ? rows.map((x) => <ProfileRow key={x.uid ?? x.buildId} x={x} own={ownsPlayer(me, x) || mineIds.has(x.buildId)} />)
          : <div className="empty">{region || q ? <>no matches. <button onClick={clear}>Clear filters</button></> : 'no profiles yet'}</div>}
      </div>
      <div ref={end} className="pix-end" aria-hidden="true" />
    </main>
  )
}
