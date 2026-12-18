/*
  Author: Runor Ewhro
  description: the order of the previous and next board buttons: the Boards list at the time a board was opened from
               it, or every board by its top score, fixed while stepping.
*/

import type { BoardsResponse } from '@/domain/leaderboard/api'

let run: string[] = []

export const startRun = (ids: string[]) => { run = ids }
export const endRun = () => { run = [] }

export function stepOrder(resonatorId: string, boards: BoardsResponse | null): string[] {
  if (!run.includes(resonatorId) && boards) run = boards.boards.filter((b) => b.top).sort((a, b) => b.topScore - a.topScore).map((b) => b.resonatorId)
  return run.includes(resonatorId) ? run : []
}
