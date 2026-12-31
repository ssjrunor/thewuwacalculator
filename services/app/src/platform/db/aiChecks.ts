/*
  Author: Runor Ewhro
  description: the ai_checks table (platform/ai): recording a check, reusing an earlier answer for the same input,
               today's spend per task, a task's mode, and the counts staff see.
*/

import { AI_MODES, DEFAULT_AI_MODE, type AiMode, type AiOutcome, type AiTask } from '../shared/ai.ts'
import { uuidv7 } from '../shared/ids.ts'

export interface AiCheckRow {
  id: string
  task: AiTask
  subject_kind: string
  subject_id: string
  input_sha256: string
  model: string
  prompt_ver: string
  mode: Exclude<AiMode, 'off'>
  output: string | null
  error: string | null
  outcome: AiOutcome | null
  neurons: number
  ms: number
  at: number
}

export const aiModeKey = (task: AiTask) => `ai_mode:${task}`

// the task's mode, shadow when none is stored or the stored one is unknown
export async function aiMode(db: D1Database, task: AiTask): Promise<AiMode> {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(aiModeKey(task)).first<{ value: string }>()
  return AI_MODES.find((mode) => mode === row?.value) ?? DEFAULT_AI_MODE
}

export const setAiModeStatement = (db: D1Database, task: AiTask, mode: AiMode, now: number) =>
  db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(aiModeKey(task), mode, now)

// the newest answer for this input under the same task, model and prompt version
export const cachedAiCheck = (db: D1Database, task: AiTask, inputSha: string, model: string, promptVer: string) =>
  db.prepare(`SELECT * FROM ai_checks WHERE task = ? AND input_sha256 = ? AND model = ? AND prompt_ver = ? AND output IS NOT NULL
      ORDER BY at DESC LIMIT 1`).bind(task, inputSha, model, promptVer).first<AiCheckRow>()

// the neurons a task spent since `since`
export async function aiSpentSince(db: D1Database, task: AiTask, since: number): Promise<number> {
  const row = await db.prepare('SELECT coalesce(sum(neurons), 0) AS spent FROM ai_checks WHERE task = ? AND at >= ?').bind(task, since)
    .first<{ spent: number }>()
  return row?.spent ?? 0
}

// the insert for one check, with the id it gives the row
export function insertAiCheckStatement(db: D1Database, check: Omit<AiCheckRow, 'id' | 'outcome'>) {
  const id = uuidv7(check.at)
  return { id, statement: db.prepare(`INSERT INTO ai_checks (id, task, subject_kind, subject_id, input_sha256, model, prompt_ver, mode,
      output, error, outcome, neurons, ms, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
    .bind(id, check.task, check.subject_kind, check.subject_id, check.input_sha256, check.model, check.prompt_ver, check.mode,
      check.output, check.error, check.neurons, check.ms, check.at) }
}

export const setAiOutcomeStatement = (db: D1Database, id: string, outcome: AiOutcome) =>
  db.prepare('UPDATE ai_checks SET outcome = ? WHERE id = ?').bind(outcome, id)

// a task's checks since `since`: how many, how many failed, the neurons spent and the outcomes the features recorded
export async function aiSummary(db: D1Database, task: AiTask, since: number) {
  const { results } = await db.prepare(`SELECT outcome, count(*) AS n, sum(error IS NOT NULL) AS failed, coalesce(sum(neurons), 0) AS neurons
      FROM ai_checks WHERE task = ? AND at >= ? GROUP BY outcome`).bind(task, since)
    .all<{ outcome: AiOutcome | null; n: number; failed: number; neurons: number }>()
  const outcomes: Partial<Record<AiOutcome, number>> = {}
  let checks = 0, failed = 0, neurons = 0
  for (const row of results) {
    checks += row.n
    failed += row.failed
    neurons += row.neurons
    if (row.outcome) outcomes[row.outcome] = row.n
  }
  return { checks, failed, neurons, outcomes }
}
