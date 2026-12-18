/*
  Author: Runor Ewhro
  description: a card's status for the app: refused (with the reason), pending, reading, or its build and scoring
               progress. a card whose build was deleted shows as refused until it is sent again.
*/

import type { CardStatusResponse } from '@lb/contract/api'
import type { ApiEnv } from '../../env.ts'
import type { ErrorCode } from '../../http/envelope.ts'
import type { CardRecord } from '../../cards/registry.ts'
import { parseBuildId } from '../../shared/ids.ts'
import { boardOf } from '../../shared/stubs.ts'

// the current board row of the build a read card created
async function placedBuild(env: Pick<ApiEnv, 'BOARDS'>, card: CardRecord) {
  const key = card.build ? parseBuildId(card.build) : null
  if (!key) return null
  const [row] = await boardOf(env, key.resonator).standings(key.resonator, [key.local])
  return row ? { id: card.build!, row } : null
}

// whether the build created from a card was deleted
export const buildDeleted = async (env: Pick<ApiEnv, 'BOARDS'>, card: CardRecord): Promise<boolean> =>
  (await placedBuild(env, card))?.row.state === 'deleted'

export async function cardStatus(env: Pick<ApiEnv, 'BOARDS'>, card: CardRecord): Promise<CardStatusResponse> {
  if (card.status === 'blocked') return { cardId: card.id, status: 'rejected', rejectReason: 'blocked' }
  if (card.status === 'rejected') {
    return { cardId: card.id, status: 'rejected', rejectReason: (card.reject_reason ?? 'unreadable') as ErrorCode }
  }
  if (card.status === 'pending') return { cardId: card.id, status: 'pending' }
  const build = await placedBuild(env, card)
  if (!build) return { cardId: card.id, status: 'reading' }
  if (build.row.state === 'deleted') return { cardId: card.id, status: 'rejected', rejectReason: 'deleted' }
  const read = { buildId: build.id, resonatorId: build.row.formId, verified: build.row.verified }
  if (build.row.state !== 'active') return { cardId: card.id, status: 'scored', ...read, active: false }
  // every stored build is scored as itself, and a verified one is ranked when its score is in
  const status = build.row.scoring ? 'scoring' : build.row.cellKey != null ? 'scored' : 'insufficient_data'
  return { cardId: card.id, status, ...read, active: true }
}
