/*
  Author: Runor Ewhro
  description: staff tools for a submission: its record, reads and card image, submitting builds without a bot check,
               reading a submission again, placing one refused for its uid alone, and blocking its link.
*/

import type { StaffSubmissionResponse } from '@lb/contract/api'
import type { BuildReadResult } from '@lb/contract/read'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { formatBuildId, uidToText } from '../../../platform/shared/ids.ts'
import { unpackSnapshot } from '../../shared/snapshotPack.ts'
import { attachSubmissionReportsStatement } from '../../db/moderation.ts'
import { authorize, type Staff, staffActor, staffAudit as audit } from '../../../platform/auth/staff.ts'
import { buildRef } from '../builds/lifecycle.ts'
import { placeRead } from '../read/ingest.ts'
import { submissionRef, findSubmission } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { cardImageKey, buildReadKey } from '../../shared/r2.ts'
import { buildDeleted, submissionStatus } from '../submissions/status.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { takeSubmission } from '../submissions/intake.ts'
import { sendReads } from '../read/queue.ts'
import { BUILD_STATE } from '../../shared/board.ts'

const GONE = "couldn't find that card"

export async function submissionOr404(context: RouteContext, submissionId: string) {
  const found = await findSubmission(context.env, submissionId)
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

async function staffSubmission(context: RouteContext, submissionId: string, build: StaffSubmissionResponse['build'] = null): Promise<StaffSubmissionResponse> {
  const { ref, card: submission } = await submissionOr404(context, submissionId)
  const [history, evidence] = await Promise.all([ref.stub.history(ref.shard, ref.no),
    submission.read_ver ? context.env.CARDS.get(buildReadKey(submission.id, submission.read_ver)) : Promise.resolve(null)])
  return {
    cardId: submission.id, source: submission.source, status: submission.status, rejectReason: submission.reject_reason, drawnAt: submission.kuro_last_modified, fetchedAt: submission.fetched_at,
    imageKept: submission.image_erased_at == null, buildId: submission.build,
    reads: history.reads.map((read) => ({ parserVer: read.parser_ver, outcome: read.outcome, uid: read.uid == null ? null : uidToText(read.uid),
      resonatorId: read.resonator == null ? null : String(read.resonator), at: read.at })),
    events: history.events.map((event) => ({ at: event.at, kind: event.kind, actor: event.actor, data: parsed(event.data) })),
    read: evidence ? await evidence.json<BuildReadResult>() : null,
    build,
  }
}

// GET /admin/cards/:id
async function inspectSubmission(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  return json(await staffSubmission(context, context.params.id))
}

// GET /admin/builds/:id/card: the submission a build was read from, and the stored build
async function inspectBuildSubmission(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  const ref = buildRef(context.env, context.params.id)
  const build = await ref.board.buildRecord(ref.resonator, ref.local)
  if (!build) throw new HttpError('not_found', `couldn't find build ${formatBuildId(ref)}`)
  return json(await staffSubmission(context, build.card, { id: ref.id, uid: uidToText(build.uid),
    snapshot: unpackSnapshot(build.snap), verified: build.verified, removed: build.state === BUILD_STATE.deleted }))
}

// GET /admin/cards/:id/image: the stored card image, uncached
async function submissionImage(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  const { card: submission } = await submissionOr404(context, context.params.id)
  const object = submission.image_erased_at == null ? await context.env.CARDS.get(cardImageKey(submission)) : null
  if (!object) throw new HttpError('not_found', "the card's image is gone")
  return new Response(object.body, { headers: { 'content-type': submission.content_type, 'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store' } })
}

// POST /admin/cards/:id/reread: queues a read with the current reader; a read that matches another build replaces the
// submission's build (ingest.ts)
async function rereadSubmission(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const { ref, card: submission } = await submissionOr404(context, context.params.id)
  if (submission.status === 'blocked') throw new HttpError('bad_request', 'this card is blocked')
  if (submission.image_erased_at != null) throw new HttpError('bad_request', "the card's image is gone")
  // set a submission whose build was deleted to pending, so its read places a new build
  if (await buildDeleted(context.env, submission)) await ref.stub.setStatus(ref.shard, ref.no, 'pending', null)
  await context.env.READ_QUEUE.send({ cardId: submission.id })
  await audit(context, who, { action: 'card.reread', subjectKind: 'card', subjectId: submission.id }).run()
  return json({ ok: true }, { status: 202 })
}

// POST /admin/cards/:id/uid { uid }: places a submission refused for its uid alone under the uid staff entered, as
// the player's build with the rest of its read; the submission's reports move to the build
async function setSubmissionUid(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const body = await readJsonBody(context.request)
  const uid = typeof body.uid === 'string' ? body.uid.replace(/\s+/g, '') : ''
  if (!/^[1-9]\d{8}$/.test(uid)) throw new HttpError('bad_request', 'a UID has 9 digits')
  const { card: submission } = await submissionOr404(context, context.params.id)
  if (submission.status !== 'rejected' || submission.reject_reason !== 'uid_unreadable') {
    throw new HttpError('bad_request', 'only cards refused for their UID take one')
  }
  const evidence = submission.read_ver ? await context.env.CARDS.get(buildReadKey(submission.id, submission.read_ver)) : null
  const read = evidence ? await evidence.json<BuildReadResult>() : null
  if (!read?.awaitingUid) throw new HttpError('bad_request', 'the reader missed more than the UID')
  const snapshot = { ...read.awaitingUid, uid }
  const placed = await placeRead(context.env, submission, { ...read, outcome: 'ok', uid, snapshot }, { now: context.now, checks: false })
  if (placed.kind !== 'placed') {
    throw new HttpError('bad_request', 'that UID is suspended or banned, so the card was refused')
  }
  await context.env.DB.batch([attachSubmissionReportsStatement(context.env.DB, submission.id, placed.buildId, uid),
    audit(context, who, { action: 'card.uid_set', subjectKind: 'card', subjectId: submission.id,
      data: { uid, read: read.awaitingUid.uid || null, buildId: placed.buildId } })])
  return json({ ok: true, buildId: placed.buildId })
}

export async function blockSubmissionId(context: RouteContext, submissionId: string, who: Staff): Promise<boolean> {
  const submission = submissionRef(context.env, submissionId)
  return submission ? (await submission.stub.block(submission.shard, submission.no, staffActor(who))) != null : false
}

// submits a build for a moderator through the POST /cards intake without a turnstile check or freshness limit, for
// test reads and re-checks; a new submission returns 202, a known link its current status with 200
async function adminSubmitBuild(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const body = await readJsonBody(context.request)
  const { card: submission, duplicate } = await takeSubmission(context, body.input)
  // moderator reads have no owner
  if (!duplicate) await context.env.READ_QUEUE.send({ cardId: submission.id })
  await audit(context, who, { action: 'card.admin_submit', subjectKind: 'card', subjectId: submission.id, data: { duplicate } }).run()
  return json({ ...(await submissionStatus(context.env, submission)), duplicate }, { status: duplicate ? 200 : 202 })
}

// maximum builds in one staff batch; kuro fetches run a few at a time
const ADMIN_BUILDS_PER_BATCH = 50

const ADMIN_BATCH_FETCHES = 4

// submits several builds without turnstile (scripts/ingest/discord-card-links.mjs): new submissions are read as one
// queue batch, and a known link is reported as a duplicate. results follow the request order
async function adminSubmitBuilds(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const body = await readJsonBody(context.request)
  const inputs = Array.isArray(body.inputs) ? [...new Set(body.inputs.filter((x): x is string => typeof x === 'string'))] : []
  if (!inputs.length) throw new HttpError('bad_link', 'send at least one card link or file name')
  if (inputs.length > ADMIN_BUILDS_PER_BATCH) throw new HttpError('bad_request', `send up to ${ADMIN_BUILDS_PER_BATCH} cards at once`)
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
        const { card: submission, duplicate } = await takeSubmission(context, input)
        // moderator reads have no owner
        if (!duplicate) reads.push({ cardId: submission.id })
        results[index] = { input, ok: true, cardId: submission.id, status: duplicate ? submission.status : 'pending', duplicate }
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
    await context.env.DB.batch(taken.map((result) => audit(context, who, { action: 'card.admin_submit', subjectKind: 'card',
      subjectId: result.cardId, data: { duplicate: result.duplicate, batch: true } })))
  }
  return json({ results })
}

async function blockSubmission(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  if (!await blockSubmissionId(context, context.params.id, who)) throw new HttpError('not_found', "couldn't find that card")
  await audit(context, who, { action: 'card.block', subjectKind: 'card', subjectId: context.params.id }).run()
  return json({ ok: true })
}

export const routes: Route[] = [
  ['POST', '/admin/cards', adminSubmitBuild],
  ['POST', '/admin/cards/batch', adminSubmitBuilds],
  ['POST', '/admin/cards/:id/block', blockSubmission],
  ['GET', '/admin/cards/:id', inspectSubmission],
  ['GET', '/admin/cards/:id/image', submissionImage],
  ['GET', '/admin/builds/:id/card', inspectBuildSubmission],
  ['POST', '/admin/cards/:id/reread', rereadSubmission],
  ['POST', '/admin/cards/:id/uid', setSubmissionUid],
]
