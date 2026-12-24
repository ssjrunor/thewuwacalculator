/*
  Author: Runor Ewhro
  description: checks the Energy Regen list's paging: the cursor each page gives the next request, and the list built
               from the pages read so far (board/useErList erListOf).
*/

import { describe, expect, it } from 'vitest'
import type { BoardResponse, BoardRow } from '@/domain/leaderboard/api'
import { lbq } from '../../core/api/queries'
import { NONE } from '../../core/boardFilter'
import { erListOf } from '../useErList'

const rowOf = (rank: number) => ({ rank, buildId: `1205-${rank}`, formId: '1205', uid: null, name: null, region: '6', sequence: 0,
  score: 100, damage: 1, drawnAt: 0, scenario: { id: 's' } }) as unknown as BoardRow
const page = (ranks: number[], next: string | null | undefined, searched?: number) =>
  ({ rows: ranks.map(rowOf), total: 500, next, searched }) as unknown as BoardResponse

describe('the range query', () => {
  const options = lbq.boardEr('1205', { ...NONE, erMin: 120 })

  it('requests the next page from the cursor, and stops at the end', () => {
    const next = options.getNextPageParam!
    expect(next(page([1], 'c2'), [], undefined, [])).toBe('c2')
    expect(next(page([1], null), [], undefined, [])).toBeUndefined()
    expect(next(page([1], undefined), [], undefined, [])).toBeUndefined()
  })

  it('is keyed under its board, so invalidating the board includes it', () => {
    expect(options.queryKey.slice(0, 3)).toEqual(['lb', 'board', '1205'])
  })
})

describe('erListOf', () => {
  it('starts empty, loading, before the first page', () => {
    expect(erListOf('k', '1205', undefined, true, null)).toEqual({ key: 'k', rows: [], total: null, next: undefined, searched: 0,
      loading: true, error: null })
  })

  it('joins pages in order, with the last page total, cursor and reach', () => {
    const list = erListOf('k', '1205', [page([1, 2], 'c2', 40), page([3], null)], false, null)
    expect(list.rows.map((row) => row.rank)).toEqual([1, 2, 3])
    expect(list.rows[0]).toMatchObject({ resonatorId: '1205', total: 500 })
    expect(list.total).toBe(500)
    expect(list.next).toBeNull()
    // the last page has no reach, so the first page's reach is used
    expect(list.searched).toBe(40)
  })

  it('preserves the read pages when a later page fails', () => {
    const error = new Error('down')
    const list = erListOf('k', '1205', [page([1], 'c2')], false, error)
    expect(list).toMatchObject({ next: 'c2', total: 500, error })
    expect(list.rows).toHaveLength(1)
  })
})
