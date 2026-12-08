/*
  Author: Runor Ewhro
  description: POST /cards (submit a link or card file name), POST /cards/image
               (upload the card's image) and GET /cards/:id (read and scoring
               status). a submit fetches the card from kuro,
               stores the image privately, records the card in its registry
               shard (cards/registry.ts) and queues the read. a known link
               returns its existing card without a fetch, since kuro does not
               rewrite card files. an uploaded image named as kuro names its cards
               is submitted by that name; any other is stored as it came, and its
               build is unverified.
*/

import { MAX_CARDS_PER_SUBMIT, splitCardInputs, type CardStatusResponse, type SubmitCardRequest, type SubmitCardResponse,
  type SubmitCardResult, type SubmitCardsRequest, type SubmitCardsResponse } from '@lb/contract/api'
import { CARD_IMAGE } from '@lb/contract/media'
import { limits } from '../../env.ts'
import { HttpError, clientIp, json, readJsonBody, type ErrorCode } from '../../lib/http.ts'
import { isFreshCard } from './freshness.ts'
import { sha256Hex, uploadHash } from '../../lib/hash.ts'
import { requireTurnstile } from '../../lib/turnstile.ts'
import { requireFresh } from '../auth/claims.ts'
import { CARD_PARSER_VER } from '@lb/parser-version'
import { sessionUids } from '../../db/identity.ts'
import type { RouteContext } from '../router.ts'
import { optionalSession } from '../auth/sessions.ts'
import { boardOf, cardRef, shardOfLink } from '../stubs.ts'
import { parseBuildId, uidToText } from '../../lib/ids.ts'
import { cardImageKey, type CardRecord, type NewCard } from '../../cards/registry.ts'
import type { ApiEnv, ReadMessage } from '../../env.ts'
import { fetchIdentified, identifyCard, type CollectedCard } from './collect.ts'
import { sniffImageType } from './fetch.ts'
import { cardUrlFromName } from './link.ts'
import { storeCardImage } from './store.ts'
import { imageSize } from '../media/store.ts'

export async function rateLimit(limiter: RateLimit, key: string): Promise<void> {
  const { success } = await limiter.limit({ key })
  if (!success) throw new HttpError('rate_limited', 'too many requests, take a breather')
}

export interface TakenCard {
  card: CardRecord
  // the link was already a card, so nothing new was stored or queued
  duplicate: boolean
  // first drawn within the freshness window (proves control for a login)
  fresh: boolean
}

// the card the user's link names. a known link is answered from the database without fetching (kuro never rewrites a
// card file); only a new card, or a refused one whose image was erased, is fetched from kuro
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
  if (known && !erased(known)) {
    const fresh = isFreshCard(known.kuro_last_modified, now, freshMaxAgeSeconds)
    if (mustBeFresh) requireFresh(fresh)
    // a fresh card proves its uid, and a login reads it and places its build whatever its state
    return { ...(mustBeFresh ? { card: known, duplicate: true } : await takeKnown(context, shard, known)), fresh }
  }
  const fetched = await fetchIdentified(identified, options)
  if (!fetched.ok) throw new HttpError(fetched.code as ErrorCode, fetched.message)
  // a login refuses a stale card before anything is stored
  if (mustBeFresh) requireFresh(fetched.card.fresh)
  const { card, duplicate } = await recordCard(context, shard, { ...fetched.card, source: 'kuro' }, known)
  return { card, duplicate, fresh: fetched.card.fresh }
}

// only refused cards with erased images are stored again; known readable evidence retains its original card timestamp
const erased = (card: CardRecord) => card.status === 'rejected' && card.image_erased_at != null

// a card sent again: re-read from the stored image when its reads all failed (reader down), it was refused while its
// uid was suspended, or an earlier reader version refused it; a uid that is still suspended is refused again. a card
// whose build its player deleted is read again only for a session with the uid
async function takeKnown(context: RouteContext, shard: ReturnType<typeof shardOfLink>, known: CardRecord): Promise<Pick<TakenCard, 'card' | 'duplicate'>> {
  if ((known.status === 'read' || known.status === 'rejected') && await buildDeleted(context.env, known)) {
    const { ownerUids = [] } = await readOwner(context)()
    if (known.uid == null || !ownerUids.includes(uidToText(known.uid))) return { card: known, duplicate: true }
    await shard.stub.setStatus(shard.shard, known.no, 'pending', null)
    return { card: { ...known, status: 'pending', reject_reason: null }, duplicate: false }
  }
  if (known.status === 'rejected' && (known.reject_reason === 'read_failed' || known.reject_reason === 'suspended' || rereadable(known))) {
    await shard.stub.setStatus(shard.shard, known.no, 'pending', null)
    return { card: { ...known, status: 'pending', reject_reason: null }, duplicate: false }
  }
  return { card: known, duplicate: true }
}

// a card an earlier reader version refused is read once more by a newer reader version
const REREAD_REASONS = new Set(['unreadable', 'uid_unreadable', 'incomplete_build'])
function rereadable(card: CardRecord): boolean {
  if (!REREAD_REASONS.has(card.reject_reason ?? '')) return false
  return card.read_ver !== null && card.read_ver !== CARD_PARSER_VER
}

// a collected card stored and recorded; `known` is its earlier row when its image was erased
async function recordCard(context: RouteContext, shard: ReturnType<typeof shardOfLink>, collected: NewCard & Pick<CollectedCard, 'bytes'>,
  known: CardRecord | null): Promise<{ card: CardRecord; duplicate: boolean }> {
  const { env } = context
  if (known) {
    // a card whose image was erased is read again from its new copy
    await storeCardImage(env.CARDS, cardImageKey(known), collected.bytes, collected.contentType)
    await shard.stub.restoreImage(shard.shard, known.no)
    return { card: { ...known, status: 'pending', reject_reason: null, image_erased_at: null }, duplicate: false }
  }
  // the registry numbers the card before the image is stored under that number; a card whose image was never stored
  // stays pending without one, and its read is skipped until the link is sent again
  const { card, inserted } = await shard.stub.record(shard.shard, {
    linkHash: collected.linkHash, imageSha256: collected.imageSha256, contentType: collected.contentType,
    byteSize: collected.byteSize, source: collected.source, lastModified: collected.lastModified,
  })
  if (inserted) await storeCardImage(env.CARDS, cardImageKey(card), collected.bytes, collected.contentType)
  return { card, duplicate: !inserted }
}

// the card of an uploaded image: kuro's own when the file is named as kuro names one and kuro still has it, else the
// image as it came. the same image uploaded again is the same card
async function takeImage(context: RouteContext, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<Pick<TakenCard, 'card' | 'duplicate'>> {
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
  // what the reader would refuse by its shape alone is refused here, before a read
  if (!size || !size.height || Math.abs(size.width / size.height / CARD_IMAGE.aspect - 1) > CARD_IMAGE.skew
    || size.width < CARD_IMAGE.minWidth || size.width > CARD_IMAGE.maxWidth) {
    throw new HttpError('bad_image', "that's not a whole build card")
  }
  const imageSha256 = await sha256Hex(bytes)
  const hash = await uploadHash(env.LINK_HASH_KEY, imageSha256)
  const shard = shardOfLink(env, hash)
  const known = await shard.stub.byLink(shard.shard, hash)
  if (known && !erased(known)) return takeKnown(context, shard, known)
  return recordCard(context, shard, { linkHash: hash, imageSha256, contentType, byteSize: bytes.length, source: 'upload', lastModified: now, bytes },
    known)
}

// the current board row of the build a read card created
async function placedBuild(env: Pick<ApiEnv, 'BOARDS'>, card: CardRecord) {
  const key = card.build ? parseBuildId(card.build) : null
  if (!key) return null
  const [row] = await boardOf(env, key.resonator).standings(key.resonator, [key.local])
  return row ? { id: card.build!, row } : null
}

// whether the build a card made was deleted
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
  // every kept build is scored as itself, and a verified one is ranked once its score is in
  const status = build.row.scoring ? 'scoring' : build.row.cellKey != null ? 'scored' : 'insufficient_data'
  return { cardId: card.id, status, ...read, active: true }
}

// the read owner for a submitted card, resolved once per request and only for new cards
function readOwner(context: RouteContext) {
  let owner: Promise<{ ownerUids?: string[] }> | null = null
  return () => owner ??= (async () => {
    const session = await optionalSession(context)
    const held = session ? (await sessionUids(context.env.LB, session, context.now)).map((row) => row.uid) : []
    return held.length ? { ownerUids: held } : {}
  })()
}

// read messages for several cards sent as one queue batch, so their reads share one warm reader page; a batch's
// cards go in order of arrival, at most the queue's 100 per call
export async function sendReads(env: Pick<ApiEnv, 'READ_QUEUE'>, messages: ReadMessage[]): Promise<void> {
  for (let start = 0; start < messages.length; start += 100) {
    // a multi-card send marks its messages bulk, which leaves the reader browser up between batches; a single card's
    // read closes it
    await env.READ_QUEUE.sendBatch(messages.slice(start, start + 100).map((body) => ({ body: messages.length > 1 ? { ...body, bulk: true } : body })))
  }
}

// queue a taken card's read when it is new; with `reads`, the read is collected for one sendReads
async function acceptCard(context: RouteContext, taken: Pick<TakenCard, 'card' | 'duplicate'>, owner: ReturnType<typeof readOwner>,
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

export async function submitCard(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  const body = await readJsonBody<Partial<SubmitCardRequest>>(request)
  await requireTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, ip)
  const response = await acceptCard(context, await takeCard(context, body.input), readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// POST /cards/image?name=<file name> with the image as the body and the bot check's token in x-turnstile-token.
// anyone may upload a card for any uid, under the same limits as links
export async function uploadCard(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  const { cardMaxBytes } = limits(env)
  const tooLarge = () => new HttpError('too_large', `that image is over ${cardMaxBytes / 1024 / 1024} MB`)
  if (Number(request.headers.get('content-length') ?? 0) > cardMaxBytes) throw tooLarge()
  await requireTurnstile(request.headers.get('x-turnstile-token'), env.TURNSTILE_SECRET, ip)
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.length > cardMaxBytes) throw tooLarge()
  const taken = await takeImage(context, context.url.searchParams.get('name') ?? '', bytes)
  const response = await acceptCard(context, taken, readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// submits several cards under one bot check. each card counts against the submit limit like a single submission,
// cards past the limit return rate_limited, refused cards do not affect the rest, and results follow the request
// order
export async function submitCards(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  const body = await readJsonBody<Partial<SubmitCardsRequest>>(request)
  const inputs = Array.isArray(body.inputs) ? splitCardInputs(body.inputs.filter((x): x is string => typeof x === 'string').join(' ')) : []
  if (!inputs.length) throw new HttpError('bad_link', 'no card links yet')
  if (inputs.length > MAX_CARDS_PER_SUBMIT) throw new HttpError('bad_request', `up to ${MAX_CARDS_PER_SUBMIT} cards at a time`)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  await requireTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, ip)
  const owner = readOwner(context)
  const results: SubmitCardResult[] = []
  const reads: ReadMessage[] = []
  let limited: HttpError | null = null
  for (const [index, input] of inputs.entries()) {
    try {
      if (limited) throw limited
      if (index > 0) await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
      results.push({ input, ok: true, card: await acceptCard(context, await takeCard(context, input), owner, reads) })
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error('batch submit failed', error)
        results.push({ input, ok: false, error: { code: 'internal', message: "couldn't submit this card :(" } })
        continue
      }
      if (error.code === 'rate_limited') limited = error
      results.push({ input, ok: false, error: { code: error.code, message: error.message } })
    }
  }
  // a card recorded but never queued (the send failed) is sent again by upkeep once it has waited pending
  await sendReads(env, reads)
  const response: SubmitCardsResponse = { results }
  return json(response)
}

export async function getCardStatus(context: RouteContext): Promise<Response> {
  const ref = cardRef(context.env, context.params.id)
  const card = ref ? await ref.stub.get(ref.shard, ref.no) : null
  if (!card) throw new HttpError('not_found', "couldn't find that card")
  return json(await cardStatus(context.env, card))
}
