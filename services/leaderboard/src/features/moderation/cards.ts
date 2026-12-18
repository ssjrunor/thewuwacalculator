/*
  Author: Runor Ewhro
  description: staff tools for a card: read its record, reads and image, submit cards without a bot check, read a card
               again, place a card refused for its uid alone, and block its link.
*/

import type { StaffCardResponse } from '@lb/contract/api'
import type { CardReadResult } from '@lb/contract/read'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { formatBuildId, uidToText } from '../../shared/ids.ts'
import { unpackSnapshot } from '../../shared/snapshotPack.ts'
import { attachCardReportsStatement } from '../../db/moderation.ts'
import { authorize, type Staff, staffActor, staffAudit as audit } from '../../auth/staff.ts'
import { buildRef } from '../builds/lifecycle.ts'
import { placeRead } from '../read/ingest.ts'
import { cardRef, findCard } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { cardImageKey, cardReadKey } from '../../shared/r2.ts'
import { buildDeleted, cardStatus } from '../cards/status.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { takeCard } from '../cards/intake.ts'
import { sendReads } from '../read/queue.ts'
import { BUILD_STATE } from '../../shared/board.ts'

const GONE = "couldn't find that card"

export async function cardOr404(context: RouteContext, cardId: string) {
  const found = await findCard(context.env, cardId)
  if (!found) throw new HttpError('not_found', GONE)
  return found
}

const parsed = (data: string | null): unknown => {
  if (data == null) return null
  try {
    return JSON.parse(data)
  } catch {
    return data
  }
}

async function staffCard(context: RouteContext, cardId: string, build: StaffCardResponse['build'] = null): Promise<StaffCardResponse> {
  const { ref, card } = await cardOr404(context, cardId)
  const [history, evidence] = await Promise.all([ref.stub.history(ref.shard, ref.no),
    card.read_ver ? context.env.CARDS.get(cardReadKey(card.id, card.read_ver)) : Promise.resolve(null)])
  return {
    cardId: card.id, source: card.source, status: card.status, rejectReason: card.reject_reason, drawnAt: card.kuro_last_modified, fetchedAt: card.fetched_at,
    imageKept: card.image_erased_at == null, buildId: card.build,
    reads: history.reads.map((read) => ({ parserVer: read.parser_ver, outcome: read.outcome, uid: read.uid == null ? null : uidToText(read.uid),
      resonatorId: read.resonator == null ? null : String(read.resonator), at: read.at })),
    events: history.events.map((event) => ({ at: event.at, kind: event.kind, actor: event.actor, data: parsed(event.data) })),
    read: evidence ? await evidence.json<CardReadResult>() : null,
    build,
  }
}

// GET /admin/cards/:id
async function inspectCard(context: RouteContext): Promise<Response> {
  await authorize(context, 'reports.review')
  return json(await staffCard(context, context.params.id))
}

// GET /admin/builds/:id/card: the card a build was read from, and the stored build
async function inspectBuildCard(context: RouteContext): Promise<Response> {
  await authorize(context, 'reports.review')
  const ref = buildRef(context.env, context.params.id)
  const build = await ref.board.buildRecord(ref.resonator, ref.local)
  if (!build) throw new HttpError('not_found', `couldn't find build ${formatBuildId(ref)}`)
  return json(await staffCard(context, build.card, { id: ref.id, uid: uidToText(build.uid),
    snapshot: unpackSnapshot(build.snap), verified: build.verified, removed: build.state === BUILD_STATE.deleted }))
}

// GET /admin/cards/:id/image: the stored image, uncached
export async function cardImage(context: RouteContext): Promise<Response> {
  await authorize(context, 'reports.review')
  const { card } = await cardOr404(context, context.params.id)
  const object = card.image_erased_at == null ? await context.env.CARDS.get(cardImageKey(card)) : null
  if (!object) throw new HttpError('not_found', "the card's image is gone")
  return new Response(object.body, { headers: { 'content-type': card.content_type, 'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store' } })
}

// POST /admin/cards/:id/reread: queues a read with the current reader; a read that matches another build replaces the
// card's build (ingest.ts)
async function rereadCard(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'cards.moderate')
  const { ref, card } = await cardOr404(context, context.params.id)
  if (card.status === 'blocked') throw new HttpError('bad_request', 'this card is blocked')
  if (card.image_erased_at != null) throw new HttpError('bad_request', "the card's image is gone")
  // set a card whose build was deleted to pending, so its read places a new build
  if (await buildDeleted(context.env, card)) await ref.stub.setStatus(ref.shard, ref.no, 'pending', null)
  await context.env.READ_QUEUE.send({ cardId: card.id })
  await audit(context, who, { action: 'card.reread', subjectKind: 'card', subjectId: card.id }).run()
  return json({ ok: true }, { status: 202 })
}

// POST /admin/cards/:id/uid { uid }: places a card refused for its uid alone under the uid staff entered, as the
// player's build with the rest of its read; the card's reports move to the build
async function setCardUid(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'cards.moderate')
  const body = await readJsonBody<{ uid?: unknown }>(context.request)
  const uid = typeof body.uid === 'string' ? body.uid.replace(/\s+/g, '') : ''
  if (!/^[1-9]\d{8}$/.test(uid)) throw new HttpError('bad_request', 'a UID has 9 digits')
  const { card } = await cardOr404(context, context.params.id)
  if (card.status !== 'rejected' || card.reject_reason !== 'uid_unreadable') {
    throw new HttpError('bad_request', 'only cards refused for their UID take one')
  }
  const evidence = card.read_ver ? await context.env.CARDS.get(cardReadKey(card.id, card.read_ver)) : null
  const read = evidence ? await evidence.json<CardReadResult>() : null
  if (!read?.awaitingUid) throw new HttpError('bad_request', 'the reader missed more than the UID')
  const snapshot = { ...read.awaitingUid, uid }
  const placed = await placeRead(context.env, card, { ...read, outcome: 'ok', uid, snapshot }, { now: context.now, checks: false })
  if (placed.kind !== 'placed') {
    throw new HttpError('bad_request', 'that UID is suspended or banned, so the card was refused')
  }
  await context.env.LB.batch([attachCardReportsStatement(context.env.LB, card.id, placed.buildId, uid),
    audit(context, who, { action: 'card.uid_set', subjectKind: 'card', subjectId: card.id,
      data: { uid, read: read.awaitingUid.uid || null, buildId: placed.buildId } })])
  return json({ ok: true, buildId: placed.buildId })
}

export async function blockCardId(context: RouteContext, cardId: string, who: Staff): Promise<boolean> {
  const card = cardRef(context.env, cardId)
  return card ? (await card.stub.block(card.shard, card.no, staffActor(who))) != null : false
}

// submits a card for a moderator through the POST /cards intake without a turnstile check or freshness limit, for
// test reads and re-checks; a new card returns 202, a known link its current status with 200
async function adminSubmitCard(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'cards.moderate')
  const body = await readJsonBody<{ input?: unknown }>(context.request)
  const { card, duplicate } = await takeCard(context, body.input)
  // moderator reads have no owner
  if (!duplicate) await context.env.READ_QUEUE.send({ cardId: card.id })
  await audit(context, who, { action: 'card.admin_submit', subjectKind: 'card', subjectId: card.id, data: { duplicate } }).run()
  return json({ ...(await cardStatus(context.env, card)), duplicate }, { status: duplicate ? 200 : 202 })
}

// maximum cards in one staff batch; kuro fetches run a few at a time
const ADMIN_CARDS_PER_BATCH = 50

const ADMIN_BATCH_FETCHES = 4

// submits several cards without turnstile (scripts/ingest/discord-card-links.mjs): new cards are read as one queue
// batch, and a known card is reported as a duplicate. results follow the request order
async function adminSubmitCards(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'cards.moderate')
  const body = await readJsonBody<{ inputs?: unknown }>(context.request)
  const inputs = Array.isArray(body.inputs) ? [...new Set(body.inputs.filter((x): x is string => typeof x === 'string'))] : []
  if (!inputs.length) throw new HttpError('bad_link', 'send at least one card link or file name')
  if (inputs.length > ADMIN_CARDS_PER_BATCH) throw new HttpError('bad_request', `send up to ${ADMIN_CARDS_PER_BATCH} cards at once`)
  type Result = { input: string; ok: true; cardId: string; status: string; duplicate: boolean }
    | { input: string; ok: false; error: { code: string; message: string } }
  const results: Result[] = new Array(inputs.length)
  const reads: ReadMessage[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(ADMIN_BATCH_FETCHES, inputs.length) }, async () => {
    while (next < inputs.length) {
      const index = next
      next += 1
      const input = inputs[index]
      try {
        const { card, duplicate } = await takeCard(context, input)
        // moderator reads have no owner
        if (!duplicate) reads.push({ cardId: card.id })
        results[index] = { input, ok: true, cardId: card.id, status: duplicate ? card.status : 'pending', duplicate }
      } catch (error) {
        if (!(error instanceof HttpError)) console.error('admin batch submit failed', input, error)
        results[index] = { input, ok: false, error: error instanceof HttpError ? { code: error.code, message: error.message }
          : { code: 'internal', message: 'could not take this card' } }
      }
    }
  }))
  await sendReads(context.env, reads)
  const taken = results.filter((result) => result.ok)
  if (taken.length) {
    await context.env.LB.batch(taken.map((result) => audit(context, who, { action: 'card.admin_submit', subjectKind: 'card',
      subjectId: result.cardId, data: { duplicate: result.duplicate, batch: true } })))
  }
  return json({ results })
}

export async function blockCard(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'cards.moderate')
  if (!await blockCardId(context, context.params.id, who)) throw new HttpError('not_found', "couldn't find that card")
  await audit(context, who, { action: 'card.block', subjectKind: 'card', subjectId: context.params.id }).run()
  return json({ ok: true })
}

export const routes: Route[] = [
  ['POST', '/admin/cards', adminSubmitCard],
  ['POST', '/admin/cards/batch', adminSubmitCards],
  ['POST', '/admin/cards/:id/block', blockCard],
  ['GET', '/admin/cards/:id', inspectCard],
  ['GET', '/admin/cards/:id/image', cardImage],
  ['GET', '/admin/builds/:id/card', inspectBuildCard],
  ['POST', '/admin/cards/:id/reread', rereadCard],
  ['POST', '/admin/cards/:id/uid', setCardUid],
]
