/*
  Author: Runor Ewhro
  description: the boards the previous and next buttons step through: the Boards list as it was when one was opened
               from it, or every board by its top score. the order is fixed while stepping, so a new score does not
               move it.
*/

import type { BoardsResponse } from '@/domain/leaderboard/api'

let run: string[] = []

export const startRun = (ids: string[]) => { run = ids }
export const endRun = () => { run = [] }

export function runOf(resonatorId: string, boards: BoardsResponse | null): string[] {
  if (!run.includes(resonatorId) && boards) run = boards.boards.filter((b) => b.top).sort((a, b) => b.topScore - a.topScore).map((b) => b.resonatorId)
  return run.includes(resonatorId) ? run : []
}
