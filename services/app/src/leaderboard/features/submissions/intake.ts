/*
  Author: Runor Ewhro
  description: accepts a submission: identifies a card link or file name, fetches a new card image from kuro, stores
               it, records the submission in its registry shard (leaderboard/submissions/registry.ts) and queues its
               read with the uids of the submitter's session. a known link returns its submission without a fetch.
*/

import { CARD_IMAGE } from '@app/contract/media'
import type { SubmitBuildResponse } from '@lb/contract/api'
import { BUILD_PARSER_VER } from '@lb/parser-version'
import { limits } from '../../../env.ts'
import { HttpError, type ErrorCode } from '../../../platform/http/envelope.ts'
import type { RouteContext } from '../../../platform/http/router.ts'
import { requireFresh } from '../../../platform/auth/claims.ts'
import { optionalSession } from '../../../platform/auth/sessions.ts'
import { sessionUids } from '../../../platform/db/identity.ts'
import { isFreshCard } from '../../submissions/freshness.ts'
import { fetchIdentified, identifyCard, type CollectedCard } from '../../submissions/collect.ts'
import { sniffImageType } from '../../submissions/fetch.ts'
import { cardUrlFromName } from '../../submissions/link.ts'
import { storeCardImage } from '../../submissions/images.ts'
import type { SubmissionRecord, NewSubmission } from '../../submissions/registry.ts'
import { sha256Hex, uploadHash } from '../../../platform/shared/hash.ts'
import { imageSize } from '../../../platform/shared/imageBytes.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { cardImageKey } from '../../shared/r2.ts'
import { shardOfLink } from '../../shared/stubs.ts'
import { buildDeleted, submissionStatus } from './status.ts'

interface TakenSubmission {
  card: SubmissionRecord
  // the link was already submitted, so nothing was stored or queued
  duplicate: boolean
  // drawn within the freshness window (proves control for a login)
  fresh: boolean
}

// resolves a link to its submission: a known link from the database, because kuro never rewrites a card file; a new card,
// or a known one without its image, from kuro
export async function takeSubmission(context: RouteContext, input: unknown, { mustBeFresh = false } = {}): Promise<TakenSubmission> {
  if (typeof input !== 'string') throw new HttpError('bad_link', 'no card link yet')
  const { env, now } = context
  const { cardMaxBytes, freshMaxAgeSeconds } = limits(env)
  const options = {
    linkHashKey: env.LINK_HASH_KEY, maxBytes: cardMaxBytes, freshMaxAgeSeconds, now,
    rules: { host: env.KURO_CARD_HOST, pathPrefix: env.KURO_CARD_PATH_PREFIX },
  }
  const identified = await identifyCard(input, options)
  if (!identified.ok) throw new HttpError(identified.code as ErrorCode, identified.message)
  const shard = shardOfLink(env, identified.linkHash)
  const known = await shard.stub.byLink(shard.shard, identified.linkHash)
  if (known && !await needsImage(env, known)) {
    const fresh = isFreshCard(known.kuro_last_modified, now, freshMaxAgeSeconds)
    if (mustBeFresh) requireFresh(fresh)
    // a fresh card proves its uid; a login reads the card and places its build whatever its state
    return { ...(mustBeFresh ? { card: known, duplicate: true } : await takeKnown(context, shard, known)), fresh }
  }
  const fetched = await fetchIdentified(identified, options)
  if (!fetched.ok) throw new HttpError(fetched.code as ErrorCode, fetched.message)
  // a login refuses an old card before anything is stored
  if (mustBeFresh) requireFresh(fetched.card.fresh)
  const { card: submission, duplicate } = await recordSubmission(context, shard, { ...fetched.card, source: 'kuro' }, known)
  return { card: submission, duplicate, fresh: fetched.card.fresh }
}

// whether a known submission's image must be stored again: a refused one's was erased, or an unread one's never
// reached storage. a submission with readable evidence keeps its original timestamp
async function needsImage(env: Pick<RouteContext['env'], 'CARDS'>, submission: SubmissionRecord): Promise<boolean> {
  if (submission.status === 'rejected' && submission.image_erased_at != null) return true
  const unread = submission.status === 'pending' || (submission.status === 'rejected' && submission.reject_reason === 'read_failed')
  return unread && await env.CARDS.head(cardImageKey(submission)) === null
}

// a submission sent again is read again from its stored image when its reads all failed, an earlier reader version refused
// it, or it was refused during a suspension of its uid that has ended. a submission whose build was deleted is read again
// for any sender and becomes a new build
async function takeKnown(context: RouteContext, shard: ReturnType<typeof shardOfLink>, known: SubmissionRecord): Promise<Pick<TakenSubmission, 'card' | 'duplicate'>> {
  if ((known.status === 'read' || known.status === 'rejected') && await buildDeleted(context.env, known)) {
    await shard.stub.setStatus(shard.shard, known.no, 'pending', null)
    return { card: { ...known, status: 'pending', reject_reason: null }, duplicate: false }
  }
  if (known.status === 'rejected' && (known.reject_reason === 'read_failed' || known.reject_reason === 'suspended' || rereadable(known))) {
    await shard.stub.setStatus(shard.shard, known.no, 'pending', null)
    return { card: { ...known, status: 'pending', reject_reason: null }, duplicate: false }
  }
  return { card: known, duplicate: true }
}

// a newer reader version reads a submission refused by an earlier one once more
const REREAD_REASONS = new Set(['unreadable', 'uid_unreadable', 'incomplete_build'])
function rereadable(submission: SubmissionRecord): boolean {
  if (!REREAD_REASONS.has(submission.reject_reason ?? '')) return false
  return submission.read_ver !== null && submission.read_ver !== BUILD_PARSER_VER
}

// store a collected card image and record its submission; `known` is its earlier row when its image is missing
async function recordSubmission(context: RouteContext, shard: ReturnType<typeof shardOfLink>, collected: NewSubmission & Pick<CollectedCard, 'bytes'>,
  known: SubmissionRecord | null): Promise<{ card: SubmissionRecord; duplicate: boolean }> {
  const { env } = context
  if (known) {
    // read a submission without its image again from the new copy
    await storeCardImage(env.CARDS, cardImageKey(known), collected.bytes, collected.contentType)
    await shard.stub.restoreImage(shard.shard, known.no)
    return { card: { ...known, status: 'pending', reject_reason: null, image_erased_at: null }, duplicate: false }
  }
  // the registry numbers the submission before its image is stored under that number; if the store fails, the read
  // refuses the submission (read_failed), and sending it again stores the image
  const { card: submission, inserted } = await shard.stub.record(shard.shard, {
    linkHash: collected.linkHash, imageSha256: collected.imageSha256, contentType: collected.contentType,
    byteSize: collected.byteSize, source: collected.source, lastModified: collected.lastModified,
  })
  if (inserted) await storeCardImage(env.CARDS, cardImageKey(submission), collected.bytes, collected.contentType)
  return { card: submission, duplicate: !inserted }
}

// the submission of an uploaded image: kuro's original when the file has a kuro name and kuro has it, else the uploaded
// image. uploading the same image returns the same submission
export async function takeImage(context: RouteContext, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Pick<TakenSubmission, 'card' | 'duplicate'>> {
  const { env, now } = context
  if (cardUrlFromName(name, { host: env.KURO_CARD_HOST, pathPrefix: env.KURO_CARD_PATH_PREFIX })) {
    try {
      return await takeSubmission(context, name)
    } catch (error) {
      if (!(error instanceof HttpError) || error.code !== 'fetch_failed') throw error
    }
  }
  const contentType = sniffImageType(bytes)
  if (!contentType) throw new HttpError('bad_image', 'cards need to be JPEG or PNG')
  const size = imageSize(bytes, contentType)
  // refuse an image by its shape before queueing a read
  if (!size || !size.height || Math.abs(size.width / size.height / CARD_IMAGE.aspect - 1) > CARD_IMAGE.skew
    || size.width < CARD_IMAGE.minWidth || size.width > CARD_IMAGE.maxWidth) {
    throw new HttpError('bad_image', "that's not a whole build card")
  }
  const imageSha256 = await sha256Hex(bytes)
  const hash = await uploadHash(env.LINK_HASH_KEY, imageSha256)
  const shard = shardOfLink(env, hash)
  const known = await shard.stub.byLink(shard.shard, hash)
  if (known && !await needsImage(env, known)) return takeKnown(context, shard, known)
  return recordSubmission(context, shard, { linkHash: hash, imageSha256, contentType, byteSize: bytes.length, source: 'upload', lastModified: now, bytes },
    known)
}

// the read owner for a submission, resolved once per request and only for new submissions
export function readOwner(context: RouteContext) {
  let owner: Promise<{ ownerUids?: string[] }> | null = null
  return () => owner ??= (async () => {
    const session = await optionalSession(context)
    const held = session ? (await sessionUids(context.env.DB, session, context.now)).map((row) => row.uid) : []
    return held.length ? { ownerUids: held } : {}
  })()
}

// queue an accepted submission's read when it is new; with `reads`, collect the read for one sendReads call
export async function acceptSubmission(context: RouteContext, taken: Pick<TakenSubmission, 'card' | 'duplicate'>, owner: ReturnType<typeof readOwner>,
  reads?: ReadMessage[]): Promise<SubmitBuildResponse> {
  const { card: submission } = taken
  // only new submissions enter the read queue, and duplicates return the existing status
  const duplicate = taken.duplicate
  if (!taken.duplicate) {
    const message = { cardId: submission.id, ...await owner() }
    if (reads) reads.push(message)
    else await context.env.READ_QUEUE.send(message)
  }
  // a known submission returns its full status route response, including any refusal reason
  return { ...(await submissionStatus(context.env, submission)), duplicate }
}
