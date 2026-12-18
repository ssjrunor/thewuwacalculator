/*
  Author: Runor Ewhro
  description: a board page's context menu entries: a row's team and weapon as filters, and the board's own actions
               (pin, link, clear filters, step).
*/

import { useMemo } from 'react'
import { ChevronLeft, ChevronRight, FilterX, Sword, UsersRound } from 'lucide-react'
import { useMenuContributions } from '@/application/context-menu/AppContextMenu'
import type { MenuContribution } from '@/application/context-menu/menuContributions'
import type { MenuEntry } from '@/shared/ui/CtxMenu.tsx'
import { isNoFilter } from '@/domain/entities/leaderboardPreferences'
import type { Filter } from '../core/boardFilter'
import { stepOrder } from '../viewer/boardRun'
import { resName } from '../core/game'
import { boardPath } from '../core/routes'
import { type Row } from '../core/rows'
import { boardPinned, getPins, toggleBoardPin } from '../viewer/pins'
import { useScope } from '../core/scope'
import { boardEntries, useLinkAct } from '../menus/menus'

// a row's team and weapon as this board's filters; pressing an active one clears it
function rowFilterEntries(x: Row, filter: Filter, set: (patch: Partial<Filter>) => void): MenuEntry[] {
  if (!x.scenario) return []
  const team = x.scenario.teamKey, weapon = x.scenario.weaponId
  return [
    filter.team === team
      ? { id: 'filter:team', label: 'Any team', icon: <UsersRound size="1em" />, onSelect: () => set({ team: null }) }
      : { id: 'filter:team', label: 'Only this team', icon: <UsersRound size="1em" />, onSelect: () => set({ team }) },
    filter.weapon === weapon
      ? { id: 'filter:weapon', label: 'Any weapon', icon: <Sword size="1em" />, onSelect: () => set({ weapon: null }) }
      : { id: 'filter:weapon', label: 'Only this weapon', icon: <Sword size="1em" />, onSelect: () => set({ weapon }) },
  ]
}

export function useBoardMenus({ rid, filter, set, clear }: {
  rid: string
  filter: Filter
  set: (patch: Partial<Filter>) => void
  // clears every filter and the search
  clear: () => void
}) {
  const { boards, go } = useScope()
  const links = useLinkAct()

  const rows = useMemo<MenuContribution<Row>[]>(() => [{
    id: 'board-filters', group: 'filter',
    when: (x) => x.resonatorId === rid,
    build: (x) => rowFilterEntries(x, filter, set),
  }], [filter, rid, set])
  useMenuContributions('lb.build', rows)

  const page = useMemo<MenuContribution[]>(() => [{
    // groups are sorted by name, which puts this one before the route's own entries ('app')
    id: 'board-page', group: 'a-board',
    build: () => {
      const run = stepOrder(rid, boards), here = run.indexOf(rid), n = run.length
      const at = (by: number) => run[((here + by) % n + n) % n]
      const step = (by: number): MenuEntry => ({
        id: `board:step:${by}`, label: `${by < 0 ? 'Previous' : 'Next'}: ${resName(at(by))}`,
        icon: by < 0 ? <ChevronLeft size="1em" /> : <ChevronRight size="1em" />,
        onSelect: () => go(boardPath(at(by)), { replace: true, by }),
      })
      return [
        ...boardEntries(rid, boardPinned(getPins(), rid), { ...links, pin: toggleBoardPin }, null),
        ...(isNoFilter(filter) ? [] : [{ id: 'board:clear', label: 'Clear filters', icon: <FilterX size="1em" />, onSelect: clear }]),
        ...(n > 1 ? [{ type: 'separator' } as const, step(-1), step(1)] : []),
      ]
    },
  }], [boards, clear, filter, go, links, rid])
  useMenuContributions('app.background', page)
}
