/*
  Author: Runor Ewhro
  description: the leaderboard's view choices (sorts, filters, views) as useState-style hooks over the app's persisted
               leaderboard preferences.
*/

import { useCallback } from 'react'
import { useAppStore } from '@/application/state/index'
import { isNoFilter, LB_NO_FILTER, type LbBoardFilter, type LeaderboardPreferences } from '@/domain/entities/leaderboardPreferences'

type Prefs = LeaderboardPreferences
type Next<T> = T | ((current: T) => T)
const resolve = <T>(next: Next<T>, current: T): T => typeof next === 'function' ? (next as (current: T) => T)(current) : next

// one remembered choice: a page's section and the choice's key, as [value, set]
export function useLbPref<S extends keyof Prefs, K extends Exclude<keyof Prefs[S], 'filters'>>(
  section: S, key: K,
): [Prefs[S][K], (next: Next<Prefs[S][K]>) => void] {
  const value = useAppStore((s) => s.ui.leaderboardPreferences[section][key])
  const set = useCallback((next: Next<Prefs[S][K]>) => {
    useAppStore.getState().setLbPrefs((prefs) => {
      const current = prefs[section][key]
      const value = resolve(next, current)
      return Object.is(value, current) ? prefs : { ...prefs, [section]: { ...prefs[section], [key]: value } }
    })
  }, [section, key])
  return [value, set]
}

const sameFilter = (a: LbBoardFilter, b: LbBoardFilter) => a.team === b.team && a.weapon === b.weapon && a.region === b.region
  && a.sequence === b.sequence && a.erMin === b.erMin && a.erMax === b.erMax

// a board's own filters, stored only when set
const boardFilterOf = (prefs: Prefs, rid: string): LbBoardFilter => prefs.board.filters[rid] ?? LB_NO_FILTER

export function useBoardFilter(rid: string): [LbBoardFilter, (next: Next<LbBoardFilter>) => void] {
  const filter = useAppStore((s) => boardFilterOf(s.ui.leaderboardPreferences, rid))
  const set = useCallback((next: Next<LbBoardFilter>) => {
    useAppStore.getState().setLbPrefs((prefs) => {
      const current = boardFilterOf(prefs, rid)
      const value = resolve(next, current)
      if (sameFilter(value, current)) return prefs
      const others = { ...prefs.board.filters }
      delete others[rid]
      return { ...prefs, board: { ...prefs.board, filters: isNoFilter(value) ? others : { ...others, [rid]: value } } }
    })
  }, [rid])
  return [filter, set]
}
