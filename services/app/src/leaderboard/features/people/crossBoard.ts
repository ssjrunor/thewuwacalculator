/*
  Author: Runor Ewhro
  description: reads builds from several boards (bookmarks, a profile's featured builds, the feed and activity), with
               one standings call per board in parallel.
*/

import { resonatorForms, sharedResonatorId } from '@lb/contract/identity'
import type { ApiEnv } from '../../../env.ts'
import { formatBuildId, parseBuildId } from '../../../platform/shared/ids.ts'
import { boardOf } from '../../shared/stubs.ts'
import type { RowView } from '../../shared/board.ts'

// each id's row on its board, without invalid ids and deleted builds
export async function rowsOf(env: Pick<ApiEnv, 'BOARDS'>, ids: string[]): Promise<Map<string, RowView>> {
  const byBoard = new Map<number, number[]>()
  for (const id of new Set(ids)) {
    const key = parseBuildId(id)
    if (key) byBoard.set(key.resonator, [...byBoard.get(key.resonator) ?? [], key.local])
  }
  const found = new Map<string, RowView>()
  await Promise.all([...byBoard].map(async ([resonator, locals]) => {
    const rows = await boardOf(env, resonator).standings(resonator, locals)
    rows.forEach((row, i) => { if (row) found.set(formatBuildId({ resonator, local: locals[i] }), row) })
  }))
  return found
}

// whether others can open a build: stored, verified and not hidden by its owner; D1 checks the player's listing
export const isOpen = (row: RowView | undefined): row is RowView =>
  !!row && row.state === 'active' && row.verified && !row.ownerHidden

// the resonator on each build's card, by build id. an id names its board, which is the resonator except for a rover,
// so only rover builds are read from their boards; a missing one gets the shared id
export async function formsOf(env: Pick<ApiEnv, 'BOARDS'>, ids: string[]): Promise<(id: string) => string | null> {
  const rows = await rowsOf(env, ids.filter((id) => resonatorForms(resonatorOfId(id) ?? '').length > 1))
  return (id) => {
    const board = resonatorOfId(id)
    return rows.get(id)?.formId ?? (board && sharedResonatorId(board))
  }
}

// reads the board's resonator from a build id
export const resonatorOfId = (id: string): string | null => {
  const key = parseBuildId(id)
  return key ? String(key.resonator) : null
}
