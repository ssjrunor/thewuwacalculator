/*
  Author: Runor Ewhro
  description: the queue messages: lb-read for one submission, and lb-score for a build's job, a group of builds sharing a
               program, or a rollout's reuse offer.
*/

// each score message has the sending board, the job generation and the builds' packed snapshots
// delivery is at least once, and boards count a cell once per generation
// `lane: 'bulk'` uses lb-score-bulk (rescores and rollouts), so new builds run first

// lb-read: one submission to read
export interface ReadMessage {
  // the submission's public id
  cardId: string
  // every uid in the submitter's session; a build read with any of them is the owner's
  ownerUids?: string[]
  // set when sent with other submissions (a bulk submit, a requeue), which leaves the reader browser open for the rest
  bulk?: boolean
  // set on a requeued read, which runs only while its submission is still pending, because the first message may still retry
  pending?: boolean
}

// one cell of one build's job, for recording a result or a dead cell
export interface CellRef {
  // the board: its resonator
  res: number
  local: number
  gen: number
  rs: number
  cell: number
  // the scenario id without its ruleset: '<resonator>:<team>:<weapon>'
  key: string
}

// an old score offered for reuse (leaderboard/shared/board.ts OldCell), its stats base64
export interface OldCellBody {
  key: string
  status: 'ok' | 'unsupported'
  score: number | null
  damage: number | null
  dpr: number | null
  flags: number
  reason: string | null
  stats: string | null
  // reused only when the build's program is unchanged, because the new scorer's generator differs
  program?: true
}

// a rollout's fan-out of one build: old scores to reuse, and cells to score
export interface ReuseMessage {
  k: 'r'
  res: number
  local: number
  gen: number
  rs: number
  rid: string
  // the ruleset of the old scores, by number and id
  from: number
  fid: string
  // the ruleset whose detail object has the old detail, when it is not fid
  did?: string
  lane: 'bulk'
  snap: string
  // the job's cells, costliest first
  cells: Array<{ cell: number; key: string }>
  old: OldCellBody[]
}

// bulk work for one scenario cell across builds sharing a program key (domain/leaderboard/programKey.ts), scored on
// one program (scoreScenarioGroup); each build has its own job, and its result counts as any cell of it
export interface GroupMessage {
  k: 'g'
  res: number
  rs: number
  rid: string
  cell: number
  key: string
  lane: 'bulk'
  builds: Array<{ local: number; gen: number; snap: string; cs?: 1 }>
}

// one cell of a job; a lean cell (off the build's ranked weapons) has no breakdown or DPR until a fill
export interface JobCell {
  cell: number
  key: string
  lean?: 1
}

// a new build's interactive cells in one message, scored in parallel on the scoring pool's objects (leaderboard/scorer/pool.ts);
// a failed cell is sent back as its own job message
export interface JobMessage {
  k: 'j'
  res: number
  local: number
  gen: number
  rs: number
  rid: string
  // the packed snapshot (leaderboard/shared/snapshotPack.ts), base64
  snap: string
  // the cells to score, in order; `cs` computes the build's own stats with the first
  cells: JobCell[]
  cs?: 1
  // the interactive lane
  lane?: never
}

export type ScoreMessage = ReuseMessage | GroupMessage | JobMessage

const isJob = (message: ReuseMessage | JobMessage) => !!message && Number.isInteger(message.res) && Number.isInteger(message.local) &&
  Number.isInteger(message.gen) && Number.isInteger(message.rs) && typeof message.rid === 'string' && typeof message.snap === 'string'

export function isReuseMessage(value: unknown): value is ReuseMessage {
  const message = value as ReuseMessage
  return isJob(message) && message.k === 'r' && Number.isInteger(message.from) && typeof message.fid === 'string' &&
    Array.isArray(message.cells) && Array.isArray(message.old)
}

export function isJobMessage(value: unknown): value is JobMessage {
  const message = value as JobMessage
  return isJob(message) && message.k === 'j' && Array.isArray(message.cells) && message.cells.length > 0 &&
    message.cells.every((cell) => cell && Number.isInteger(cell.cell) && typeof cell.key === 'string')
}

export function isGroupMessage(value: unknown): value is GroupMessage {
  const message = value as GroupMessage
  return !!message && message.k === 'g' && Number.isInteger(message.res) && Number.isInteger(message.rs) && typeof message.rid === 'string' &&
    Number.isInteger(message.cell) && typeof message.key === 'string' && Array.isArray(message.builds) && message.builds.length > 0 &&
    message.builds.every((build) => build && Number.isInteger(build.local) && Number.isInteger(build.gen) && typeof build.snap === 'string')
}

export const isScoreMessage = (value: unknown): value is ScoreMessage => isReuseMessage(value) || isGroupMessage(value) || isJobMessage(value)

// a job message for one cell of a job, with the build's own stats when it was the job's first
export const jobOfCell = (message: JobMessage, cell: JobCell): JobMessage => ({ ...message, cells: [cell],
  cs: message.cs && cell.cell === message.cells[0].cell ? 1 : undefined })

// every cell of a job or group message, for recording a dead message's error rows
export const cellsOf = (message: JobMessage | GroupMessage): CellRef[] => message.k === 'j'
  ? message.cells.map((cell) => ({ res: message.res, local: message.local, gen: message.gen, rs: message.rs, cell: cell.cell, key: cell.key }))
  : message.builds.map((build) => ({ res: message.res, local: build.local, gen: build.gen, rs: message.rs, cell: message.cell, key: message.key }))

export const scenarioIdOf = (message: { rid: string; key: string }) => `${message.rid}:${message.key}`
