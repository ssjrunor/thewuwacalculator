/*
  Author: Runor Ewhro
  description: builds from several boards at once (bookmarks, a profile's
               featured builds, the feed and activity): ids grouped by board,
               one standings call per board, in parallel.
*/

import { resonatorForms, sharedResonatorId } from '@lb/contract/identity'
import type { ApiEnv } from '../env.ts'
import { formatBuildId, parseBuildId } from '../lib/ids.ts'
import type { RowView } from '../board/reads.ts'
import { boardOf } from './stubs.ts'

// each id's row on its board; an id that is not one, or names no build, is left out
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

// a build others may open: kept, verified and not hidden by its owner; the player listing is checked in D1
export const isOpen = (row: RowView | undefined): row is RowView =>
  !!row && row.state === 'active' && row.verified && !row.ownerHidden

// the resonator each build's card shows, by build id. an id names the board, which is the resonator itself except for
// a rover, so only rover builds are read from their boards; one its board does not have gets the shared id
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
