/*
  Author: Runor Ewhro
  description: lb-read, the build read queue: sends reads (one submit's builds as one batch, on one warm reader page),
               reads and places each card before acknowledging it, refuses a card whose reads fail for good as
               `read_failed`, and requeues lost reads.
*/

import type { ApiEnv } from '../../../env.ts'
import type { ApiServices } from '../../../platform/http/router.ts'
import { auditStatement } from '../../../platform/db/audit.ts'
import { browserReader, keepsReaderWarm, ReaderUnavailable } from '../../clients/reader.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { backoffSeconds, failsForGood, storageUp } from '../../../platform/shared/retry.ts'
import { ALL_SHARDS, shardStub, findSubmission } from '../../shared/stubs.ts'
import { ingestSubmission } from './ingest.ts'

// the age at which a pending submission is read again, because its message was lost (a failed send, or a dropped local
// queue)
export const STUCK_PENDING_MS = 30 * 60_000
// submissions each registry shard requeues per pass
const BATCH = 100

// sends the read messages of several submissions as queue batches of at most 100, in order of arrival, so their reads share
// one warm reader page
export async function sendReads(env: Pick<ApiEnv, 'READ_QUEUE'>, messages: ReadMessage[]): Promise<void> {
  for (let start = 0; start < messages.length; start += 100) {
    // a multi-submission send marks its messages bulk, which leaves the reader browser open between batches; a lone
    // submission's read closes it
    await env.READ_QUEUE.sendBatch(messages.slice(start, start + 100).map((body) => ({ body: messages.length > 1 ? { ...body, bulk: true } : body })))
  }
}

// a message is acknowledged after its read and build writes finish. a failed read waits for another attempt while the
// reader or storage is down, and otherwise refuses its submission after OWN_ATTEMPTS. the batch's submissions share one reader page, and
// release() leaves it running for a bulk batch or closes it for a lone submission, because an idle browser is billed
export async function consumeReads(batch: MessageBatch<ReadMessage>, env: ApiEnv, services: ApiServices = {}): Promise<void> {
  const reader = services.reader ?? browserReader(env.BROWSER, env.READER_URL, env.READ_MODE,
    { keepWarm: keepsReaderWarm(batch.messages.map((message) => message.body)) })
  for (const message of batch.messages) {
    try {
      const outcome = await ingestSubmission(env, message.body.cardId, { reader, sessionUids: message.body.ownerUids ?? [],
        pendingOnly: message.body.pending === true, now: Date.now() })
      console.log('read', message.body.cardId, outcome.kind, 'reason' in outcome ? outcome.reason : '')
      message.ack()
    } catch (error) {
      console.error('read failed', message.body.cardId, error)
      try {
        if (!(error instanceof ReaderUnavailable) && await failsForGood(error, message.attempts, () => storageUp(env.DB, env.CARDS))) {
          await refuseRead(env, message, Date.now(), error)
          message.ack()
          continue
        }
      } catch (settling) {
        console.error('failed read not settled', message.body.cardId, settling)
      }
      message.retry({ delaySeconds: backoffSeconds(message.attempts) })
    }
  }
  await reader.release?.()
}

// send the reads of submissions left pending for `stuckMs`, in every shard; returns the number sent
export async function requeueStuck(env: Pick<ApiEnv, 'CARD_REGISTRY' | 'READ_QUEUE'>, now: number, stuckMs: number): Promise<number> {
  let requeued = 0
  await Promise.all(ALL_SHARDS.map(async (shard) => {
    const stuck = await shardStub(env, shard).stuckPending(shard, now - stuckMs, BATCH)
    if (!stuck.length) return
    await sendReads(env, stuck.map((submission) => ({ cardId: submission.id, pending: true })))
    requeued += stuck.length
  }))
  return requeued
}

// the stored text of a read's last error: its name and message, without a stack
const ERROR_CHARS = 500
export function errorLine(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  return text.length > ERROR_CHARS ? `${text.slice(0, ERROR_CHARS - 1)}…` : text
}

// refuse a pending submission whose read failed for good as `read_failed`, with its last error and the submitter's
// uids; submitting it again, or a staff reread, can queue its stored image
async function refuseRead(env: Pick<ApiEnv, 'DB' | 'CARD_REGISTRY'>, message: Message<ReadMessage>, now: number, error?: unknown): Promise<void> {
  const found = await findSubmission(env, message.body.cardId)
  if (found?.card.status !== 'pending') return
  const { ref, card: submission } = found
  const detail = { error: error === undefined ? 'every read attempt was used' : errorLine(error), attempts: message.attempts,
    owners: message.body.ownerUids ?? [] }
  await ref.stub.setStatus(ref.shard, submission.no, 'rejected', 'read_failed', null, detail)
  await auditStatement(env.DB, { actorKind: 'system', actorId: null, action: 'card.dead_letter', subjectKind: 'card',
    subjectId: submission.id, data: { attempts: message.attempts, error: detail.error } }, now).run()
}

// lb-read-dlq: refuse the submissions whose messages used every attempt
export async function settleDeadReads(batch: MessageBatch<ReadMessage>, env: Pick<ApiEnv, 'DB' | 'CARD_REGISTRY'>, now: number): Promise<void> {
  for (const message of batch.messages) {
    try {
      await refuseRead(env, message, now)
      message.ack()
    } catch (error) {
      console.error('dead read not settled', message.body.cardId, error)
      message.retry({ delaySeconds: backoffSeconds(message.attempts) })
    }
  }
}
