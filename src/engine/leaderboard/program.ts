/*
  Author: Runor Ewhro
  description: the recorded and hashed form of a score's rotation program. it excludes ruleset ids, so an unchanged
               program has the same hash on every ruleset, and a rollout with a new generator reuses the scores with
               equal hashes (scorer/reuse.ts).
*/

import type { CombatScenario } from '@/domain/entities/combatScenario'
import type { ScenarioDef } from '@/domain/leaderboard/ruleset'
import type { InterpretationResult } from '@/engine/rotationGen'
import { canonicalJson, sha256Hex } from '@/domain/leaderboard/canonical'

// the version of the program hash; version 1 included the scenario id, and so its ruleset's, and matches no other
// ruleset's hash
export const PROGRAM_HASH_V = 2

export interface ProgramDocument {
  v: typeof PROGRAM_HASH_V
  teamId: string
  initialOnFieldMemberId: string
  members: Array<{ id: string; resonatorId: string }>
  program: CombatScenario['program']['program']
  omissions?: Array<Record<string, unknown>>
}

// the generator's output in the form a score records it: the opener, the seats in order and the program
export function programDocumentOf(def: ScenarioDef, scenario: CombatScenario, omissions?: Array<Record<string, unknown>>): ProgramDocument {
  return {
    v: PROGRAM_HASH_V,
    teamId: def.teamId,
    initialOnFieldMemberId: scenario.initialOnFieldMemberId,
    members: scenario.team.members.map((member) => ({ id: member.id, resonatorId: member.resonatorId })),
    program: scenario.program.program,
    ...(omissions?.length ? { omissions } : {}),
  }
}

// each shared program's document texts and hashes, keyed by the document's other contents, so builds rebasing one
// program serialize and hash it once; shared programs are read-only (rebaseInterpretation)
const documentTexts = new WeakMap<object, Map<string, { text: string; sha: string }>>()

export async function programDocumentText(document: ProgramDocument): Promise<{ text: string; sha: string }> {
  const { program, ...rest } = document
  const head = JSON.stringify(rest)
  let byHead = documentTexts.get(program)
  const known = byHead?.get(head)
  if (known) return known
  const text = canonicalJson(document)
  const made = { text, sha: await sha256Hex(text) }
  if (!byHead) documentTexts.set(program, byHead = new Map())
  byHead.set(head, made)
  return made
}

// the parts of a reused program compared with the build's own: the opener and the program
export const programIdentity = (result: Extract<InterpretationResult, { status: 'interpreted' }>) =>
  canonicalJson({ opener: result.scenario.initialOnFieldMemberId, program: result.scenario.program.program })
