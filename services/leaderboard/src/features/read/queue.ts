/*
  Author: Runor Ewhro
  description: lb-read, the card read queue: sends reads (a submission's cards as one batch, on one warm reader page),
               reads and places each card before acknowledging it, marks dead letters as refused `read_failed`, and
               requeues lost reads.
*/

import type { ApiEnv } from '../../env.ts'
import type { ApiServices } from '../../http/router.ts'
import { auditStatement } from '../../db/audit.ts'
import { browserReader, keepsReaderWarm } from '../../clients/reader.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { ALL_SHARDS, shardStub, findCard } from '../../shared/stubs.ts'
import { ingestCard } from './ingest.ts'

// the age at which a pending card is read again, because its message was lost (a failed send, or a dropped local
// queue)
export const STUCK_PENDING_MS = 30 * 60_000
// cards each registry shard requeues per pass
const BATCH = 100

// sends the read messages of several cards as queue batches of at most 100, in order of arrival, so their reads share
// one warm reader page
export async function sendReads(env: Pick<ApiEnv, 'READ_QUEUE'>, messages: ReadMessage[]): Promise<void> {
  for (let start = 0; start < messages.length; start += 100) {
    // a multi-card send marks its messages bulk, which leaves the reader browser open between batches; a single card's
    // read closes it
    await env.READ_QUEUE.sendBatch(messages.slice(start, start + 100).map((body) => ({ body: messages.length > 1 ? { ...body, bulk: true } : body })))
  }
}

// a message is acknowledged after its read and build writes finish. the batch's cards share one reader page, and
// release() leaves it running for a bulk batch or closes it for a lone card, because an idle browser is billed
export async function consumeReads(batch: MessageBatch<ReadMessage>, env: ApiEnv, services: ApiServices = {}): Promise<void> {
  const reader = services.reader ?? browserReader(env.BROWSER, env.READER_URL, env.READ_MODE,
    { keepWarm: keepsReaderWarm(batch.messages.map((message) => message.body)) })
  for (const message of batch.messages) {
    try {
      const outcome = await ingestCard(env, message.body.cardId, { reader, sessionUids: message.body.ownerUids ?? [], now: Date.now() })
      console.log('read', message.body.cardId, outcome.kind, 'reason' in outcome ? outcome.reason : '')
      message.ack()
    } catch (error) {
      console.error('read failed', message.body.cardId, error)
      message.retry({ delaySeconds: 30 })
    }
  }
  await reader.release?.()
}

// send the reads of cards left pending for `stuckMs`, in every shard; returns the number sent
export async function requeueStuck(env: Pick<ApiEnv, 'CARD_REGISTRY' | 'READ_QUEUE'>, now: number, stuckMs: number): Promise<number> {
  let requeued = 0
  await Promise.all(ALL_SHARDS.map(async (shard) => {
    const stuck = await shardStub(env, shard).stuckPending(shard, now - stuckMs, BATCH)
    if (!stuck.length) return
    await sendReads(env, stuck.map((card) => ({ cardId: card.id })))
    requeued += stuck.length
  }))
  return requeued
}

// record exhausted reads as `read_failed`; submitting the card again can queue its stored image
export async function settleDeadReads(batch: MessageBatch<ReadMessage>, env: Pick<ApiEnv, 'LB' | 'CARD_REGISTRY'>, now: number): Promise<void> {
  for (const message of batch.messages) {
    const found = await findCard(env, message.body.cardId)
    if (found?.card.status === 'pending') {
      const { ref, card } = found
      await ref.stub.setStatus(ref.shard, card.no, 'rejected', 'read_failed')
      await auditStatement(env.LB, { actorKind: 'system', actorId: null, action: 'card.dead_letter', subjectKind: 'card',
        subjectId: card.id, data: { attempts: message.attempts } }, now).run()
    }
    message.ack()
  }
}
