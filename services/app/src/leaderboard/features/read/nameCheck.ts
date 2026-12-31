/*
  Author: Runor Ewhro
  description: a second read of a doubted player name, from the name line the reader cut out (read.evidence.name), by
               the card_name ai check (platform/ai). a name the check reads the same is confirmed; a name the reader
               missed is filled when two checks read it the same. in shadow mode, or when they differ, the read is kept
               and the check's reading goes on the report as a suggestion for staff.
*/

import type { BuildReadResult, ReadFlag } from '@lb/contract/read'
import type { ApiEnv } from '../../../env.ts'
import { recordAiOutcome, runImageTask } from '../../../platform/ai/run.ts'
import { fromBase64 } from '../../../platform/shared/codec.ts'

// what a report shows staff from the check: its reading, and whether it agrees with the reader's
export interface NameSuggestion {
  name: string
  agrees: boolean
}

export interface NameCheck {
  // the read with its name doubt cleared or its name filled when the check decided, else the read as it came
  read: BuildReadResult
  suggestion: NameSuggestion | null
}

// doubts about a name the reader read, and the flags of a name it could not read
const DOUBTED = new Set<ReadFlag>(['name_unconfirmed', 'name_edge'])
const MISSED = new Set<ReadFlag>(['name_unread', 'name_obscured'])

// names compared as printed: full-width forms folded, outer spaces and quotes dropped
export const sameName = (a: string, b: string) => fold(a) === fold(b)
const fold = (name: string) => name.normalize('NFKC').trim().replace(/^["'“”]+|["'“”]+$/g, '').trim()

// runs the card_name check on a read whose name is doubted or missing; the read changes only when the task is on
export async function checkName(env: Pick<ApiEnv, 'DB' | 'AI'>, cardId: string, read: BuildReadResult, now: number): Promise<NameCheck> {
  const kept = { read, suggestion: null }
  const snapshot = read.snapshot
  const flags = read.confidence.flags ?? []
  const strip = read.evidence?.name
  if (!snapshot || !strip) return kept
  const name = snapshot.name
  const doubted = name !== null && flags.some((flag) => DOUBTED.has(flag))
  const missed = name === null && flags.some((flag) => MISSED.has(flag))
  if (!doubted && !missed) return kept

  const image = { bytes: fromBase64(strip), type: 'image/png' }
  const subject = { kind: 'card', id: cardId }
  const first = await runImageTask(env, 'card_name', subject, image, now)
  if (!first?.text) return kept
  const without = (drop: Set<ReadFlag>) => flags.filter((flag) => !drop.has(flag))

  if (doubted) {
    const agrees = sameName(first.text, name)
    await recordAiOutcome(env, first.id, agrees ? 'agreed' : 'disagreed')
    if (agrees && first.mode === 'on') return { read: { ...read, confidence: { ...read.confidence, flags: without(DOUBTED) } }, suggestion: null }
    return { read, suggestion: { name: first.text, agrees } }
  }

  // a name the reader missed is filled only when a second check, made fresh, reads it the same
  const second = await runImageTask(env, 'card_name', subject, image, now, { fresh: true })
  const settled = second?.text != null && sameName(first.text, second.text)
  await recordAiOutcome(env, first.id, settled ? 'filled' : 'suggested')
  if (settled && first.mode === 'on') {
    return { read: { ...read, snapshot: { ...snapshot, name: first.text }, confidence: { ...read.confidence, flags: without(MISSED) } }, suggestion: null }
  }
  return { read, suggestion: { name: first.text, agrees: false } }
}
