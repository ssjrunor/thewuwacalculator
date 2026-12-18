/*
  Author: Runor Ewhro
  description: the review queues for public documents (list, mark reviewed, clear) and media (list by status, approve,
               or reject, which erases the bytes).
*/

import type { MediaListResponse, StaffDocumentsResponse } from '@lb/contract/api'
import { isDocumentKind, readDocument } from '@lb/contract/documents'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { notifyStatement } from '../../db/notifications.ts'
import { deleteDocumentStatement, documentQueue, documentsOf, markReviewedStatement } from '../../db/documents.ts'
import { getMedia, mediaByStatus, setMediaStatusStatement } from '../../db/media.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { authorize, staffAudit as audit, staffName } from '../../auth/staff.ts'
import { accountSlug } from '../people/people.ts'
import { mediaItem } from '../media/store.ts'

// DELETE /admin/documents/:kind/:ownerId: clears a user's document; its owner can write a new one
async function clearDocument(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'documents.moderate')
  const { kind, ownerId } = context.params
  if (!isDocumentKind(kind)) throw new HttpError('not_found', 'no such document')
  const db = context.env.LB
  await db.batch([deleteDocumentStatement(db, kind, ownerId),
    audit(context, who, { action: 'document.clear', subjectKind: 'document', subjectId: `${kind}:${ownerId}` })])
  // clearing a profile removes its name from the account's address at once, without a redirect
  if (kind === 'profile') await accountSlug(db, ownerId, context.now, { drop: true })
  return json({ ok: true })
}

// GET /admin/documents?status=unreviewed|reviewed&cursor=: public documents, newest write first; a write after a
// review makes the document unreviewed
async function listDocuments(context: RouteContext): Promise<Response> {
  await authorize(context, 'documents.moderate')
  const status = context.url.searchParams.get('status') ?? 'unreviewed'
  if (status !== 'unreviewed' && status !== 'reviewed') throw new HttpError('bad_request', 'status is unreviewed or reviewed')
  const raw = context.url.searchParams.get('cursor')
  const cursor = raw ? /^(\d+)\.(.+)$/.exec(raw) : null
  if (raw && !cursor) throw new HttpError('bad_request', 'bad cursor')
  const limit = 50
  const rows = await documentQueue(context.env.LB, status === 'reviewed', cursor ? { at: Number(cursor[1]), key: cursor[2] } : null, limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const body: StaffDocumentsResponse = {
    documents: page.map((row) => ({ kind: row.kind, ownerId: row.owner_id, body: readDocument(row.kind, row.schema_ver, row.body),
      updatedAt: row.updated_at, reviewedAt: row.reviewed_at, reviewedBy: row.reviewed_by })),
    next: rows.length > limit && last ? `${last.updated_at}.${last.kind}:${last.owner_id}` : null,
  }
  return json(body)
}

// POST /admin/documents/:kind/:ownerId/reviewed { updatedAt }: marks the version read at `updatedAt` reviewed; later
// writes stay unreviewed
async function reviewDocument(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'documents.moderate')
  const { kind, ownerId } = context.params
  if (!isDocumentKind(kind)) throw new HttpError('not_found', 'no such document')
  const { updatedAt } = await readJsonBody<{ updatedAt?: unknown }>(context.request)
  if (typeof updatedAt !== 'number') throw new HttpError('bad_request', 'send the updatedAt you read')
  const db = context.env.LB
  if (!(await documentsOf(db, [kind], [ownerId])).has(`${kind}:${ownerId}`)) throw new HttpError('not_found', 'no such document')
  const marked = await markReviewedStatement(db, kind, ownerId, updatedAt, staffName(who), context.now).run()
  if (!marked.meta.changes) throw new HttpError('duplicate', 'this changed while you were reviewing it')
  await audit(context, who, { action: 'document.reviewed', subjectKind: 'document', subjectId: `${kind}:${ownerId}`, data: { updatedAt } }).run()
  return json({ ok: true })
}

// GET /admin/media?status=pending|approved|rejected: the review queue, oldest first
async function listMedia(context: RouteContext): Promise<Response> {
  await authorize(context, 'media.review')
  const status = context.url.searchParams.get('status') ?? 'pending'
  if (status !== 'pending' && status !== 'approved' && status !== 'rejected') throw new HttpError('bad_request', 'status is pending, approved or rejected')
  const body: MediaListResponse = { media: (await mediaByStatus(context.env.LB, status, 200)).map(mediaItem) }
  return json(body)
}

// POST /admin/media/:id { status: approved | rejected }; a rejected image's bytes are erased
async function reviewMedia(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'media.review')
  const db = context.env.LB
  const media = await getMedia(db, context.params.id)
  if (!media || media.status === 'deleted' || media.status === 'rejected') throw new HttpError('not_found', "that image isn't available")
  const { status } = await readJsonBody<{ status?: unknown }>(context.request)
  if (status !== 'approved' && status !== 'rejected') throw new HttpError('bad_request', 'status is approved or rejected')
  await db.batch([setMediaStatusStatement(db, media.id, status, staffName(who), context.now),
    notifyStatement(db, { accountId: media.account_id, kind: 'media', subjectId: media.id, data: { purpose: media.purpose, status } }, context.now),
    audit(context, who, { action: status === 'approved' ? 'media.approved' : 'media.rejected', subjectKind: 'media', subjectId: media.id })])
  if (status === 'rejected') await context.env.CARDS.delete(media.r2_key)
  return json(mediaItem((await getMedia(db, media.id))!))
}

export const routes: Route[] = [
  ['DELETE', '/admin/documents/:kind/:ownerId', clearDocument],
  ['GET', '/admin/documents', listDocuments],
  ['POST', '/admin/documents/:kind/:ownerId/reviewed', reviewDocument],
  ['GET', '/admin/media', listMedia],
  ['POST', '/admin/media/:id', reviewMedia],
]
