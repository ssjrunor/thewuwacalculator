/*
  Author: Runor Ewhro
  description: stores images as media, from uploads and sign-in providers: reads the type and pixel size from the
               bytes without decoding, checks them against the purpose's limits (domain/app/media), and writes
               the bytes to CARDS with a row and an audit entry.
*/

import type { MediaItem, MediaPurpose } from '@app/contract/api'
import { MEDIA_LIMITS, megabytes } from '@app/contract/media'
import type { ApiEnv } from '../../../env.ts'
import { auditStatement } from '../../db/audit.ts'
import { sha256Hex } from '../../shared/hash.ts'
import { HttpError } from '../../http/envelope.ts'
import { insertMediaStatement, type MediaRow } from '../../db/media.ts'
import { imageSize, imageTypeOf } from '../../shared/imageBytes.ts'

export const tooLarge = (purpose: MediaPurpose) => new HttpError('too_large', `this ${purpose} is over ${megabytes(purpose)} MB`)

// stores an account's image and returns its id; `approvedBy` is the review-exempt staff member or provider, and null
// leaves it pending review
export async function storeMedia(env: Pick<ApiEnv, 'DB' | 'CARDS'>, media: { accountId: string; purpose: MediaPurpose;
  bytes: Uint8Array<ArrayBuffer>; approvedBy: string | null; source?: 'discord' | 'google' }, now: number): Promise<string> {
  const { accountId, purpose, bytes, approvedBy } = media
  const limit = MEDIA_LIMITS[purpose]
  if (!bytes.length) throw new HttpError('bad_image', 'no image came through')
  if (bytes.length > limit.bytes) throw tooLarge(purpose)
  const contentType = imageTypeOf(bytes)
  const types = limit.animated ? 'PNG, JPEG, WebP or GIF' : 'PNG, JPEG or WebP'
  if (!contentType || (contentType === 'image/gif' && !limit.animated)) throw new HttpError('bad_image', `only ${types} images`)
  const size = imageSize(bytes, contentType)
  if (!size || !size.width || !size.height) throw new HttpError('bad_image', `couldn't read the image size`)
  if (Math.max(size.width, size.height) > limit.side) {
    throw new HttpError('too_large', `this ${purpose} is over ${limit.side}px`)
  }
  const made = insertMediaStatement(env.DB, { accountId, purpose, contentType, byteSize: bytes.length, sha256: await sha256Hex(bytes),
    approvedBy }, now)
  // write the bytes before the row, so every row refers to stored bytes
  await env.CARDS.put(made.r2Key, bytes, { httpMetadata: { contentType } })
  await env.DB.batch([made.statement, auditStatement(env.DB, { actorKind: 'account', actorId: accountId, action: 'media.upload',
    subjectKind: 'media', subjectId: made.id, data: { purpose, byteSize: bytes.length, width: size.width, height: size.height,
      ...(approvedBy ? { approvedBy } : {}), ...(media.source ? { source: media.source } : {}) } }, now)])
  return made.id
}

export const mediaItem = (row: MediaRow): MediaItem => ({ id: row.id, purpose: row.purpose, contentType: row.content_type,
  byteSize: row.byte_size, status: row.status === 'deleted' ? 'rejected' : row.status, createdAt: row.created_at })
