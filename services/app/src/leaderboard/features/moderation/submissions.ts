/*
  Author: Runor Ewhro
  description: staff tools for a submission: its record, reads and card image, submitting builds without a bot check,
               the list of cards whose read placed no build, reading cards again, dismissing a refusal, placing one
               refused for its uid alone, and blocking its link.
*/

import type { StaffRead, StaffReadReason, StaffReadsResponse, StaffSubmissionResponse } from '@lb/contract/api'
import type { BuildReadResult } from '@lb/contract/read'
import { clampedInt, HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { formatBuildId, uidToText } from '../../../platform/shared/ids.ts'
import { unpackSnapshot } from '../../shared/snapshotPack.ts'
import { attachSubmissionReportsStatement, openCardCheckReports, reportChecks, resolveReportStatement } from '../../db/moderation.ts'
import { authorize, type Staff, staffActor, staffAudit as audit } from '../../../platform/auth/staff.ts'
import { buildRef } from '../builds/lifecycle.ts'
import { placeRead } from '../read/ingest.ts'
import { ALL_SHARDS, shardStub, submissionRef, findSubmission } from '../../shared/stubs.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { cardImageKey, buildReadKey } from '../../shared/r2.ts'
import { buildDeleted, submissionStatus } from '../submissions/status.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { takeSubmission } from '../submissions/intake.ts'
import { sendReads, STUCK_PENDING_MS } from '../read/queue.ts'
import { DAY_MS } from '../../../platform/shared/time.ts'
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

// readies a submission for a staff reread, or says why it can't be read again. a refused submission, or one whose build
// was deleted, goes back to pending, so its read places a build, and a read that fails again is refused and listed again
async function readyReread(context: RouteContext, who: Staff, submissionId: string): Promise<string | null> {
  const found = await findSubmission(context.env, submissionId)
  if (!found) return GONE
  const { ref, card: submission } = found
  if (submission.status === 'blocked') return 'this card is blocked'
  if (submission.image_erased_at != null) return "the card's image is gone"
  if (submission.status === 'rejected' || await buildDeleted(context.env, submission)) {
    await ref.stub.setStatus(ref.shard, ref.no, 'pending', null, staffActor(who))
  }
  return null
}

// POST /admin/cards/:id/reread: queues a read with the current reader; a read that matches another build replaces the
// submission's build (ingest.ts)
async function rereadSubmission(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const refused = await readyReread(context, who, context.params.id)
  if (refused) throw new HttpError(refused === GONE ? 'not_found' : 'bad_request', refused)
  await context.env.READ_QUEUE.send({ cardId: context.params.id })
  await audit(context, who, { action: 'card.reread', subjectKind: 'card', subjectId: context.params.id }).run()
  return json({ ok: true }, { status: 202 })
}

// the most cards one staff reread sends
const REREADS_PER_BATCH = 100

// POST /admin/reads/reread { ids }: reads several cards again as one batch, after a reader or storage fix; returns the
// ones it could not queue with the reason
async function rereadSubmissions(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const body = await readJsonBody(context.request)
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string'))] : []
  if (!ids.length) throw new HttpError('bad_request', 'send at least one card')
  if (ids.length > REREADS_PER_BATCH) throw new HttpError('bad_request', `send up to ${REREADS_PER_BATCH} cards at once`)
  const skipped: Array<{ cardId: string; reason: string }> = []
  const queued: string[] = []
  for (const id of ids) {
    const refused = await readyReread(context, who, id)
    if (refused) skipped.push({ cardId: id, reason: refused })
    else queued.push(id)
  }
  await sendReads(context.env, queued.map((cardId) => ({ cardId })))
  if (queued.length) {
    await context.env.DB.batch(queued.map((id) => audit(context, who, { action: 'card.reread', subjectKind: 'card', subjectId: id,
      data: { batch: true } })))
  }
  return json({ queued: queued.length, skipped }, { status: 202 })
}

// POST /admin/cards/:id/dismiss: takes a refused card off the reads list until it is refused again
async function dismissSubmission(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.cards.moderate')
  const { ref } = await submissionOr404(context, context.params.id)
  await ref.stub.dismiss(ref.shard, ref.no, staffActor(who))
  return json({ ok: true })
}

// the reasons a read leaves a card without a build, and the window and size of the reads list
const READ_REASONS = ['read_failed', 'unreadable', 'uid_unreadable', 'incomplete_build'] as const
const READS_DAYS = 14
const READS_LISTED = 200

// GET /admin/reads?days=: the cards whose read did not place a build, for staff to read again, fix or dismiss
async function listReads(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.reports.review')
  const { env, now } = context
  const days = clampedInt(context.url.searchParams, 'days', READS_DAYS, 90)
  const since = now - days * DAY_MS
  const [refusals, stuck] = await Promise.all([
    Promise.all(ALL_SHARDS.map((shard) => shardStub(env, shard).refusals(shard, since, READ_REASONS, READS_LISTED, true))),
    Promise.all(ALL_SHARDS.map((shard) => shardStub(env, shard).stuckPending(shard, now - STUCK_PENDING_MS, READS_LISTED))),
  ])
  const counts: StaffReadsResponse['counts'] = {}
  for (const shard of refusals) for (const [reason, n] of Object.entries(shard.counts)) counts[reason as StaffReadReason] = (counts[reason as StaffReadReason] ?? 0) + n
  const stuckCards = stuck.flat()
  if (stuckCards.length) counts.stuck = stuckCards.length
  const rows = [
    ...refusals.flatMap((shard) => shard.recent).map((card) => ({ cardId: card.id, reason: card.reason as StaffReadReason, at: card.at,
      source: card.source, imageKept: card.imageKept, uid: card.uid == null ? null : uidToText(card.uid), error: card.detail.error ?? null,
      attempts: card.detail.attempts ?? null, owners: card.detail.owners ?? [] })),
    ...stuckCards.map((card) => ({ cardId: card.id, reason: 'stuck' as const, at: card.fetched_at, source: card.source,
      imageKept: card.image_erased_at == null, uid: null, error: null, attempts: null, owners: [] as string[] })),
  ].sort((a, b) => b.at - a.at).slice(0, READS_LISTED)
  const uids = [...new Set(rows.flatMap((row) => row.owners))]
  const names = new Map<string, string | null>()
  for (let start = 0; start < uids.length; start += 90) {
    const part = uids.slice(start, start + 90)
    const { results } = await env.DB.prepare(`SELECT uid, last_name FROM players WHERE uid IN (${part.map(() => '?').join(',')})`)
      .bind(...part).all<{ uid: string; last_name: string | null }>()
    for (const row of results) names.set(row.uid, row.last_name)
  }
  const reads: StaffRead[] = rows.map((row) => ({ ...row, owners: row.owners.map((uid) => ({ uid, name: names.get(uid) ?? null })) }))
  return json({ windowDays: days, counts, reads } satisfies StaffReadsResponse)
}

// POST /admin/cards/:id/uid { uid }: places a submission refused for its uid alone under the uid staff entered, as
// the player's build with the rest of its read; the submission's reports move to the build, and the report asking for
// the uid closes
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
  const db = context.env.DB
  const answered = (await openCardCheckReports(db, submission.id, [])).filter((report) => reportChecks(report).includes('uid'))
  await db.batch([attachSubmissionReportsStatement(db, submission.id, placed.buildId, uid),
    ...answered.flatMap((report) => [
      resolveReportStatement(db, report.id, 'resolved', `Automatic: staff entered the UID, and the build was placed as ${placed.buildId}.`, context.now),
      audit(context, who, { action: 'report.resolved', subjectKind: 'report', subjectId: report.id, data: { automatic: true } })]),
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

// submits several builds without turnstile: new submissions are read as one queue batch, and a known link is reported
// as a duplicate. results follow the request order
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
  ['POST', '/admin/cards/:id/dismiss', dismissSubmission],
  ['GET', '/admin/reads', listReads],
  ['POST', '/admin/reads/reread', rereadSubmissions],
  ['POST', '/admin/cards/:id/uid', setSubmissionUid],
]
