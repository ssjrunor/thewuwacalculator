/*
  Author: Runor Ewhro
  description: image uploads for a signed-in account's documents. an upload is pending until a moderator approves it,
               and only its owner and staff can read it until then; store.ts checks and stores the bytes.
*/

import type { MediaListResponse, MediaPurpose } from '@lb/contract/api'
import { MEDIA_LIMITS } from '@lb/contract/media'
import { auditStatement } from '../../db/audit.ts'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { getMedia, mediaOf, pendingCount, setMediaStatusStatement } from '../../db/media.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { optionalSession, requireAccount } from '../../auth/sessions.ts'
import { staffName, staffWith } from '../../auth/staff.ts'
import { assertNotMuted, limitsOf } from '../../auth/writers.ts'
import { storeMedia, tooLarge, mediaItem } from './store.ts'
import { rateLimit } from '../../http/rateLimit.ts'

const isPurpose = (value: string | null): value is MediaPurpose => value === 'avatar' || value === 'banner' || value === 'card'

// POST /media?purpose=avatar|banner|card with the image as the body
async function uploadMedia(context: RouteContext): Promise<Response> {
  const { env, now } = context
  const session = await requireAccount(context)
  await rateLimit(env.SUBMIT_LIMIT, `media:${session.accountId}`)
  const purpose = context.url.searchParams.get('purpose')
  if (!isPurpose(purpose)) throw new HttpError('bad_request', 'not sure what that image is for')
  const declared = Number(context.request.headers.get('content-length') ?? 0)
  if (declared > MEDIA_LIMITS[purpose].bytes) throw tooLarge(purpose)
  const bytes = new Uint8Array(await context.request.arrayBuffer())
  await assertNotMuted(env.LB, session, now)
  // review-exempt writers are approved on upload; others are pending, with a pending limit that grows with account
  // trust
  const exempt = await staffWith(context, 'review.exempt')
  if (!exempt) {
    const { pendingMedia } = await limitsOf(env.LB, session.accountId, now)
    if (await pendingCount(env.LB, session.accountId) >= pendingMedia) {
      throw new HttpError('rate_limited', 'too many images are already waiting on staff')
    }
  }
  const id = await storeMedia(env, { accountId: session.accountId, purpose, bytes, approvedBy: exempt ? staffName(exempt) : null }, now)
  return json(mediaItem((await getMedia(env.LB, id))!), { status: 201 })
}

// size limit of a linked image returned to the app, which shrinks it before uploading
const LINK_MAX_BYTES = 40 << 20

// POST /media/link { url }: returns the image at an https link for the app to prepare and upload, because most image
// hosts send no cors headers; nothing is stored
async function fetchLinkedImage(context: RouteContext): Promise<Response> {
  const { env } = context
  const session = await requireAccount(context)
  await rateLimit(env.SUBMIT_LIMIT, `media-link:${session.accountId}`)
  const { url } = await readJsonBody<{ url?: unknown }>(context.request)
  let link: URL
  try {
    link = new URL(typeof url === 'string' ? url.trim() : '')
  } catch {
    throw new HttpError('bad_link', "that isn't a link")
  }
  if (link.protocol !== 'https:') throw new HttpError('bad_link', 'only https links')
  let response: Response
  try {
    response = await fetch(link, { headers: { accept: 'image/*' }, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new HttpError('fetch_failed', "couldn't reach that link")
  }
  if (!response.ok) throw new HttpError('fetch_failed', `that link answered ${response.status}`)
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
  if (!type.startsWith('image/')) {
    await response.body?.cancel()
    throw new HttpError('bad_image', "that link isn't an image")
  }
  const tooBig = () => new HttpError('too_large', `that image is over ${LINK_MAX_BYTES >> 20} MB`)
  if (Number(response.headers.get('content-length') ?? 0) > LINK_MAX_BYTES) {
    await response.body?.cancel()
    throw tooBig()
  }
  // cap the read because the length header may be missing or wrong
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  const reader = response.body?.getReader()
  if (!reader) throw new HttpError('fetch_failed', 'that link sent nothing')
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > LINK_MAX_BYTES) {
      await reader.cancel()
      throw tooBig()
    }
    chunks.push(value as Uint8Array<ArrayBuffer>)
  }
  return new Response(new Blob(chunks), { headers: { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store' } })
}

// GET /media: the signed-in account's uploads
async function listOwnMedia(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const body: MediaListResponse = { media: (await mediaOf(context.env.LB, session.accountId)).map(mediaItem) }
  return json(body)
}

// GET /media/:id: approved images for everyone, cached long because an id's bytes are immutable; pending images for
// the owner and staff
async function getMediaFile(context: RouteContext): Promise<Response> {
  const { env } = context
  const media = await getMedia(env.LB, context.params.id)
  if (!media || media.status === 'deleted' || media.status === 'rejected') throw new HttpError('not_found', "that image isn't available")
  if (media.status !== 'approved' && (await optionalSession(context))?.accountId !== media.account_id
    && !await staffWith(context, 'media.review')) throw new HttpError('not_found', "that image isn't available")
  const object = await env.CARDS.get(media.r2_key)
  if (!object) throw new HttpError('not_found', "that image isn't available")
  return new Response(object.body, { headers: { 'content-type': media.content_type, 'x-content-type-options': 'nosniff',
    'cache-control': media.status === 'approved' ? 'public, max-age=86400, immutable' : 'private, no-store' } })
}

// DELETE /media/:id: the owner deletes an upload, and documents that use it omit it
async function deleteOwnMedia(context: RouteContext): Promise<Response> {
  const { env, now } = context
  const session = await requireAccount(context)
  const media = await getMedia(env.LB, context.params.id)
  if (!media || media.account_id !== session.accountId || media.status === 'deleted') throw new HttpError('not_found', "that image isn't available")
  await env.LB.batch([setMediaStatusStatement(env.LB, media.id, 'deleted', null, now),
    auditStatement(env.LB, { actorKind: 'account', actorId: session.accountId, action: 'media.delete', subjectKind: 'media', subjectId: media.id }, now)])
  await env.CARDS.delete(media.r2_key)
  return json({ ok: true })
}

export const routes: Route[] = [
  ['POST', '/media', uploadMedia],
  ['POST', '/media/link', fetchLinkedImage],
  ['GET', '/media', listOwnMedia],
  ['GET', '/media/:id', getMediaFile],
  ['DELETE', '/media/:id', deleteOwnMedia],
]
