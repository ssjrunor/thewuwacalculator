/*
  Author: Runor Ewhro
  description: reads settings documents for other viewers: parsed at the current version without unapproved images,
               with the person's privacy settings. it also checks that a document's images are its writer's uploads.
*/

import { type DocumentKind, documentMedia, readDocument, withApprovedMedia } from '@lb/contract/documents'
import { type ProfileDoc } from '@app/contract/profile'
import { HttpError } from '../../http/envelope.ts'
import { documentsOf } from '../../db/documents.ts'
import { approvedOf, liveUploadsOf } from '../../db/media.ts'

export type Shown = NonNullable<ReturnType<typeof readDocument>>

// documents for a reader, keyed `kind:owner`, parsed at the current version; unapproved images are omitted unless the
// reader uploaded them
export async function shownDocuments(db: D1Database, kinds: DocumentKind[], ownerIds: string[], own: boolean): Promise<Map<string, Shown>> {
  const rows = await documentsOf(db, kinds, ownerIds)
  const read = [...rows.values()].flatMap((row) => {
    const body = readDocument(row.kind, row.schema_ver, row.body)
    return body ? [{ row, body }] : []
  })
  const approved = own ? null : await approvedOf(db, read.flatMap(({ row, body }) => documentMedia(row.kind, body)))
  return new Map(read.map(({ row, body }) => [`${row.kind}:${row.owner_id}`, approved ? withApprovedMedia(row.kind, body, approved) : body]))
}

// the account profile's privacy settings for parts beyond the shown builds; open when unset and for a uid without an
// account
export async function privacyOf(db: D1Database, accountId: string | null): Promise<ProfileDoc['privacy']> {
  if (!accountId) return { followers: true }
  const row = (await documentsOf(db, ['profile'], [accountId])).get(`profile:${accountId}`)
  const body = row ? readDocument('profile', row.schema_ver, row.body) as ProfileDoc | null : null
  return body?.privacy ?? { followers: true }
}

// checks that a document's images are the writer's uploads and none were rejected
export async function checkMedia(db: D1Database, accountId: string | null, ids: string[]): Promise<void> {
  if (!ids.length) return
  if (!accountId) throw new HttpError('unauthorized', 'sign in first')
  if ((await liveUploadsOf(db, accountId, ids)).size !== new Set(ids).size) throw new HttpError('bad_request', "that image isn't one of your uploads")
}
