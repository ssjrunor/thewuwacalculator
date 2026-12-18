/*
  Author: Runor Ewhro
  description: data attributes that open the hover surfaces: a board or player preview (data-pv), a kit icon's card
               (data-kh) and a row number's stat panel (data-sd), read by the layers in previews/.
*/

import { sharedResonatorId } from '@/domain/leaderboard/identity'
import { matesOf, type Row } from '../rows'

// a board or player link's preview
export const pvBoard = (id: string) => ({ 'data-pv': 'b', 'data-pv-id': id })
export const pvPlayer = (who: { uid: string | null; buildId: string; slug?: string; name?: string | null }) =>
  ({ 'data-pv': 'p', 'data-pv-uid': who.uid ?? '', 'data-pv-build': who.buildId, 'data-pv-slug': who.slug ?? '', 'data-pv-name': who.name ?? '' })

// a kit icon's card
export const khMate = (id: string) => ({ 'data-kh': 'mate', 'data-kh-id': id })
export const khWeapon = (id: string) => ({ 'data-kh': 'wpn', 'data-kh-id': id })
export const khSet = (id: number, pieces: number) => ({ 'data-kh': 'set', 'data-kh-id': String(id), 'data-kh-pc': String(pieces) })
// the kit's cell: the build and scenario its teammates are read from
export const khCell = (buildId: string, scenarioId: string, scored: string, members: string[]) => ({
  'data-kh-build': buildId, 'data-kh-scn': scenarioId,
  'data-kh-team': [sharedResonatorId(scored), ...matesOf(members, scored)].join(','),
})

export type PanelKind = 'crit' | 'cv' | 'stat' | 'er' | 'dpr'

// each drawn row's element and its data, read by the stat panel; entries are dropped with their elements
const rowOfEl = new WeakMap<Element, Row>()
export const bindPanelRow = (el: Element | null, x: Row) => { if (el) rowOfEl.set(el, x) }
export const panelRowOf = (el: Element): Row | undefined => rowOfEl.get(el)

// a row's number cell; none for a build without a scored cell
export function sdCell(x: Row, kind: PanelKind): Record<string, string> {
  return x.scenario && x.stats ? { 'data-sd': kind } : {}
}
