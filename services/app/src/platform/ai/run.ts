/*
  Author: Runor Ewhro
  description: runs an ai task for a feature: the task's mode, its daily budget, the answer an earlier check of the
               same input gave, the call and its record. any failure returns null, so the feature's work goes to people
               as it would without ai; nothing is approved because a model was unavailable.
*/

import type { AiAnswer, AiOutcome, AiTask } from '../shared/ai.ts'
import { sha256Hex } from '../shared/hash.ts'
import { DAY_MS } from '../shared/time.ts'
import { aiMode, aiSpentSince, cachedAiCheck, insertAiCheckStatement, setAiOutcomeStatement } from '../db/aiChecks.ts'
import { AI_TASK_DEFS } from './tasks.ts'
import { askVision, type AiBinding } from './workersAi.ts'

export interface AiEnv {
  DB: D1Database
  // absent in tests and local runs without remote bindings: every task then answers null
  AI?: AiBinding
}

// a model call that takes longer is given up, and its work goes to people
const CALL_TIMEOUT_MS = 60_000

const startOfDay = (now: number) => now - (now % DAY_MS)

// asks the task about one image for a subject (`kind`, `id`); `fresh` skips an earlier answer, for a second opinion
export async function runImageTask(env: AiEnv, task: AiTask, subject: { kind: string; id: string },
  image: { bytes: Uint8Array<ArrayBuffer>; type: string }, now: number, options: { fresh?: boolean } = {}): Promise<AiAnswer | null> {
  if (!env.AI) return null
  const db = env.DB
  const mode = await aiMode(db, task)
  if (mode === 'off') return null
  const def = AI_TASK_DEFS[task]
  const inputSha = await sha256Hex(image.bytes)
  if (!options.fresh) {
    const earlier = await cachedAiCheck(db, task, inputSha, def.model, def.promptVer)
    if (earlier) return { id: earlier.id, task, mode, text: earlier.output, cached: true }
  }
  if (await aiSpentSince(db, task, startOfDay(now)) >= def.dailyNeurons) return null

  const started = Date.now()
  let text: string | null = null
  let neurons = 0
  let error: string | null = null
  try {
    const answer = await Promise.race([
      askVision(env.AI, def.model, image, def.prompt, { thinking: def.thinking, maxTokens: def.maxTokens }),
      new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`no answer in ${CALL_TIMEOUT_MS} ms`)), CALL_TIMEOUT_MS)),
    ])
    ;({ text, neurons } = answer)
  } catch (failure) {
    error = (failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure)).slice(0, 500)
  }
  const { id, statement } = insertAiCheckStatement(db, { task, subject_kind: subject.kind, subject_id: subject.id, input_sha256: inputSha,
    model: def.model, prompt_ver: def.promptVer, mode, output: text, error, neurons, ms: Date.now() - started, at: now })
  await statement.run()
  if (error) console.error('ai check failed', task, subject.kind, subject.id, error)
  return error ? null : { id, task, mode, text, cached: false }
}

// records what the feature did with a check
export const recordAiOutcome = (env: AiEnv, id: string, outcome: AiOutcome) => setAiOutcomeStatement(env.DB, id, outcome).run()
