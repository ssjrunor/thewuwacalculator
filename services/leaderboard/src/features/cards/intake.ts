/*
  Author: Runor Ewhro
  description: submits a card: identifies a link or file name, fetches a new card from kuro, stores its image, records
               it in its registry shard (cards/registry.ts) and queues its read with the uids of the submitter's
               session. a known link returns its card without a fetch.
*/

import { CARD_IMAGE } from '@lb/contract/media'
import type { SubmitCardResponse } from '@lb/contract/api'
import { CARD_PARSER_VER } from '@lb/parser-version'
import { limits } from '../../env.ts'
import { HttpError, type ErrorCode } from '../../http/envelope.ts'
import type { RouteContext } from '../../http/router.ts'
import { requireFresh } from '../../auth/claims.ts'
import { optionalSession } from '../../auth/sessions.ts'
import { sessionUids } from '../../db/identity.ts'
import { isFreshCard } from '../../cards/freshness.ts'
import { fetchIdentified, identifyCard, type CollectedCard } from '../../cards/collect.ts'
import { sniffImageType } from '../../cards/fetch.ts'
import { cardUrlFromName } from '../../cards/link.ts'
import { storeCardImage } from '../../cards/images.ts'
import type { CardRecord, NewCard } from '../../cards/registry.ts'
import { sha256Hex, uploadHash } from '../../shared/hash.ts'
import { imageSize } from '../../shared/imageBytes.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { cardImageKey } from '../../shared/r2.ts'
import { shardOfLink } from '../../shared/stubs.ts'
import { buildDeleted, cardStatus } from './status.ts'

export interface TakenCard {
  card: CardRecord
  // the link was a known card, so nothing was stored or queued
  duplicate: boolean
  // drawn within the freshness window (proves control for a login)
  fresh: boolean
}

// resolves a link to its card: a known link from the database, because kuro never rewrites a card file; a new card,
// or a known one without its image, from kuro
export async function takeCard(context: RouteContext, input: unknown, { mustBeFresh = false } = {}): Promise<TakenCard> {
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
  const { card, duplicate } = await recordCard(context, shard, { ...fetched.card, source: 'kuro' }, known)
  return { card, duplicate, fresh: fetched.card.fresh }
}

// whether a known card's image must be stored again: a refused card's was erased, or an unread card's never reached
// storage. a card with readable evidence retains its original timestamp
async function needsImage(env: Pick<RouteContext['env'], 'CARDS'>, card: CardRecord): Promise<boolean> {
  if (card.status === 'rejected' && card.image_erased_at != null) return true
  const unread = card.status === 'pending' || (card.status === 'rejected' && card.reject_reason === 'read_failed')
  return unread && await env.CARDS.head(cardImageKey(card)) === null
}

// a card sent again is read again from its stored image when its reads all failed, an earlier reader version refused
// it, or it was refused during a suspension of its uid that has ended. a card whose build was deleted is read again
// for any sender and becomes a new build
async function takeKnown(context: RouteContext, shard: ReturnType<typeof shardOfLink>, known: CardRecord): Promise<Pick<TakenCard, 'card' | 'duplicate'>> {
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

// a newer reader version reads a card refused by an earlier one once more
const REREAD_REASONS = new Set(['unreadable', 'uid_unreadable', 'incomplete_build'])
function rereadable(card: CardRecord): boolean {
  if (!REREAD_REASONS.has(card.reject_reason ?? '')) return false
  return card.read_ver !== null && card.read_ver !== CARD_PARSER_VER
}

// store and record a collected card; `known` is its earlier row when its image is missing
async function recordCard(context: RouteContext, shard: ReturnType<typeof shardOfLink>, collected: NewCard & Pick<CollectedCard, 'bytes'>,
  known: CardRecord | null): Promise<{ card: CardRecord; duplicate: boolean }> {
  const { env } = context
  if (known) {
    // read a card without its image again from the new copy
    await storeCardImage(env.CARDS, cardImageKey(known), collected.bytes, collected.contentType)
    await shard.stub.restoreImage(shard.shard, known.no)
    return { card: { ...known, status: 'pending', reject_reason: null, image_erased_at: null }, duplicate: false }
  }
  // the registry numbers the card before its image is stored under that number; if the store fails, the read refuses
  // the card (read_failed), and sending it again stores the image
  const { card, inserted } = await shard.stub.record(shard.shard, {
    linkHash: collected.linkHash, imageSha256: collected.imageSha256, contentType: collected.contentType,
    byteSize: collected.byteSize, source: collected.source, lastModified: collected.lastModified,
  })
  if (inserted) await storeCardImage(env.CARDS, cardImageKey(card), collected.bytes, collected.contentType)
  return { card, duplicate: !inserted }
}

// the card of an uploaded image: kuro's original when the file has a kuro name and kuro has it, else the uploaded
// image. uploading the same image returns the same card
export async function takeImage(context: RouteContext, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Pick<TakenCard, 'card' | 'duplicate'>> {
  const { env, now } = context
  if (cardUrlFromName(name, { host: env.KURO_CARD_HOST, pathPrefix: env.KURO_CARD_PATH_PREFIX })) {
    try {
      return await takeCard(context, name)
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
  return recordCard(context, shard, { linkHash: hash, imageSha256, contentType, byteSize: bytes.length, source: 'upload', lastModified: now, bytes },
    known)
}

// the read owner for a submitted card, resolved once per request and only for new cards
export function readOwner(context: RouteContext) {
  let owner: Promise<{ ownerUids?: string[] }> | null = null
  return () => owner ??= (async () => {
    const session = await optionalSession(context)
    const held = session ? (await sessionUids(context.env.LB, session, context.now)).map((row) => row.uid) : []
    return held.length ? { ownerUids: held } : {}
  })()
}

// queue an accepted card's read when it is new; with `reads`, collect the read for one sendReads call
export async function acceptCard(context: RouteContext, taken: Pick<TakenCard, 'card' | 'duplicate'>, owner: ReturnType<typeof readOwner>,
  reads?: ReadMessage[]): Promise<SubmitCardResponse> {
  const { card } = taken
  // only newly accepted cards enter the read queue, and duplicates return the existing status
  const duplicate = taken.duplicate
  if (!taken.duplicate) {
    const message = { cardId: card.id, ...await owner() }
    if (reads) reads.push(message)
    else await context.env.READ_QUEUE.send(message)
  }
  // a known card returns its full status route response, including any refusal reason
  return { ...(await cardStatus(context.env, card)), duplicate }
}
