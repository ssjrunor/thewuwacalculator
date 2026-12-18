/*
  Author: Runor Ewhro
  description: erases refused cards' images after REFUSED_IMAGE_KEEP_DAYS, during which a newer reader can read them
               again; the cards stay refused.
*/

import type { ApiEnv } from '../../env.ts'
import { auditStatement } from '../../db/audit.ts'
import { cardImageKey } from '../../shared/r2.ts'
import { ALL_SHARDS, shardStub } from '../../shared/stubs.ts'

const DAY_MS = 86_400_000
// cards each registry shard erases per pass
const BATCH = 100

// refusal reasons whose images are erased after the window
const REFUSED_FOR_RETENTION = ['unreadable', 'uid_unreadable', 'incomplete_build', 'read_failed', 'suspended'] as const

// erases the images of cards refused before the window, in every shard; returns the count
export async function eraseRefusedImages(env: Pick<ApiEnv, 'LB' | 'CARD_REGISTRY' | 'CARDS' | 'REFUSED_IMAGE_KEEP_DAYS'>, now: number): Promise<number> {
  const keepMs = Math.max(1, Number(env.REFUSED_IMAGE_KEEP_DAYS) || 30) * DAY_MS
  let erased = 0
  await Promise.all(ALL_SHARDS.map(async (shard) => {
    const stub = shardStub(env, shard)
    const expired = await stub.refusedImages(shard, now - keepMs, BATCH, REFUSED_FOR_RETENTION)
    if (!expired.length) return
    await env.CARDS.delete(expired.map((card) => cardImageKey(card)))
    await stub.markErased(shard, expired.map((card) => card.no), now)
    erased += expired.length
  }))
  if (erased) {
    await auditStatement(env.LB, { actorKind: 'system', actorId: null, action: 'card.retention_erase', subjectKind: 'card',
      subjectId: 'batch', data: { cards: erased } }, now).run()
  }
  return erased
}
