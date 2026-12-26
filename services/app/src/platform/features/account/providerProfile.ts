/*
  Author: Runor Ewhro
  description: fills an account's empty profile fields (display name, avatar, banner, accent) from the provider's
               profile on the first login with one, with images copied into media as approved.
*/

// later sign-ins copy an image that was never copied while its field is empty, and replace a png copy of an image the
//   provider serves animated with an animated one
// fields set or cleared by the player are unchanged

import { DOCUMENTS, readDocument } from '@lb/contract/documents'
import { clipDisplayName, type ProfileDoc } from '@app/contract/profile'
import { auditStatement } from '../../db/audit.ts'
import { providerProfileOf, type ProviderProfile } from '../../db/accounts.ts'
import { documentsOf, putDocumentStatement } from '../../db/documents.ts'
import { mutedBy, stoppedBy } from '../../db/sanctions.ts'
import { MEDIA_LIMITS } from '@app/contract/media'
import { storeMedia } from '../media/store.ts'
import type { RouteContext } from '../../http/router.ts'
import type { LoginProvider } from '@app/contract/api'
import { isAnimatedProviderImage, isProviderImage } from '../../auth/oauth.ts'
import { providerStillsOf } from '../../db/media.ts'

// the name of the provider that approved a media or document record
const byOf = (provider: LoginProvider) => `provider:${provider}`

// the media sources of provider copies, for copiedPurposes
const SOURCES: readonly LoginProvider[] = ['discord', 'google']

type Filled = Pick<ProfileDoc, 'displayName' | 'avatar' | 'banner' | 'accent'>

// the addresses tried for an animated image (its hash starts a_), in order: discord's animated webp at the profile's
// size, at half of it, then its gif. an animated banner at 1024 measured 9.7 MB as a gif and 3.4 MB as webp
// (2026-12-09), against the 6 MB MEDIA_LIMITS store
export function animatedUrls(url: string): string[] {
  const size = Number(new URL(url).searchParams.get('size'))
  const webp = (side: number) => url.replace('.png?', '.webp?').replace(/size=\d+$/, `size=${side}&animated=true`)
  return [webp(size), webp(size / 2), url.replace('.png?', '.gif?')]
}

// the provider's image as approved media of the account, or null when there is none or it cannot be fetched: an
// animated image from the first of animatedUrls that can be stored, else the still png unless `animatedOnly`
async function importImage(context: Pick<RouteContext, 'env' | 'now'>, provider: LoginProvider, accountId: string, purpose: 'avatar' | 'banner',
  url: string | null, { animatedOnly = false } = {}): Promise<string | null> {
  if (!url || !isProviderImage(url)) return null
  for (const candidate of isAnimatedProviderImage(url) ? animatedUrls(url) : []) {
    const id = await copyImage(context, provider, accountId, purpose, candidate)
    if (id) return id
  }
  return animatedOnly ? null : copyImage(context, provider, accountId, purpose, url)
}

// the profile image fields with a png copy approved by the provider while the provider's image is animated
async function stillCopies(db: D1Database, provider: LoginProvider, accountId: string, body: Partial<ProfileDoc>, profile: ProviderProfile): Promise<Set<'avatar' | 'banner'>> {
  const fields = (['avatar', 'banner'] as const).filter((purpose) => {
    const url = purpose === 'avatar' ? profile.avatarUrl : profile.bannerUrl
    return body[purpose] != null && url != null && isAnimatedProviderImage(url)
  })
  if (!fields.length) return new Set()
  const ids = await providerStillsOf(db, accountId, fields.map((purpose) => body[purpose]!), byOf(provider))
  return new Set(fields.filter((purpose) => ids.has(body[purpose]!)))
}

async function copyImage(context: Pick<RouteContext, 'env' | 'now'>, provider: LoginProvider, accountId: string, purpose: 'avatar' | 'banner',
  url: string): Promise<string | null> {
  try {
    // workers do not support redirect 'error', so a redirect returns as a 3xx response, which is not ok
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
    if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MEDIA_LIMITS[purpose].bytes) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    return await storeMedia(context.env, { accountId, purpose, bytes, approvedBy: byOf(provider), source: provider }, context.now)
  } catch (error) {
    console.error('provider image copy failed', purpose, error)
    return null
  }
}

// the image purposes ever copied from any provider for the account; an empty field among them was cleared by the
// player
async function copiedPurposes(db: D1Database, accountId: string): Promise<Set<string>> {
  const { results } = await db.prepare(`SELECT DISTINCT json_extract(data, '$.purpose') AS purpose FROM audit_log
    WHERE actor_kind = 'account' AND actor_id = ? AND action = 'media.upload'
    AND json_extract(data, '$.source') IN (SELECT value FROM json_each(?))`)
    .bind(accountId, JSON.stringify(SOURCES)).all<{ purpose: string }>()
  return new Set(results.map((row) => row.purpose))
}

// fills the account's empty profile fields from its provider profile: every field on the first login with a profile,
// and later only images never copied. a failure leaves the field empty and does not fail the request
export async function fillProfile(context: Pick<RouteContext, 'env' | 'now'>, accountId: string, first = true): Promise<void> {
  const db = context.env.DB
  try {
    const newest = await providerProfileOf(db, accountId)
    if (!newest || await stoppedBy(db, 'account', accountId, context.now)) return
    const { provider, profile } = newest
    if (await mutedBy(db, { uid: null, accountId }, context.now)) return
    const row = (await documentsOf(db, ['profile'], [accountId])).get(`profile:${accountId}`)
    const body = row ? readDocument('profile', row.schema_ver, row.body) as ProfileDoc | null : {}
    if (!body) return
    const copied = first ? new Set<string>() : await copiedPurposes(db, accountId)
    const stills = await stillCopies(db, provider, accountId, body, profile)
    const image = (purpose: 'avatar' | 'banner', url: string | null) => stills.has(purpose)
      ? importImage(context, provider, accountId, purpose, url, { animatedOnly: true })
      : copied.has(purpose) ? Promise.resolve(null) : importImage(context, provider, accountId, purpose, url)
    const fill = await fieldsFor(body, profile, image, first, stills)
    if (!Object.keys(fill).length) return
    const parsed = DOCUMENTS.profile.schema.safeParse({ ...body, ...fill })
    if (!parsed.success) return
    // provider text is stored as reviewed; a document pending review stays pending
    const reviewedBy = !row || row.reviewed_at != null ? byOf(provider) : null
    await db.batch([putDocumentStatement(db, { kind: 'profile', ownerId: accountId, version: DOCUMENTS.profile.version, body: parsed.data,
      reviewedBy }, context.now),
      auditStatement(db, { actorKind: 'account', actorId: accountId, action: 'document.write', subjectKind: 'document',
        subjectId: `profile:${accountId}`, data: { source: provider, fields: Object.keys(fill) } }, context.now)])
  } catch (error) {
    console.error('profile fill failed', error)
  }
}

async function fieldsFor(body: Partial<ProfileDoc>, profile: ProviderProfile,
  image: (purpose: 'avatar' | 'banner', url: string | null) => Promise<string | null>, first: boolean,
  stills: Set<'avatar' | 'banner'>): Promise<Partial<Filled>> {
  const fill: Partial<Filled> = {}
  const name = profile.name ? clipDisplayName(profile.name.trim()).trim() : null
  // the name and accent are copied only at the first login, because a later empty one was cleared by the player
  if (first && body.displayName == null && name) fill.displayName = name
  if (first && body.accent == null && profile.accent) fill.accent = profile.accent
  // an empty image field, or one with the still copy of an animated provider image
  if (body.avatar == null || stills.has('avatar')) { const id = await image('avatar', profile.avatarUrl); if (id) fill.avatar = id }
  if (body.banner == null || stills.has('banner')) { const id = await image('banner', profile.bannerUrl); if (id) fill.banner = id }
  return fill
}
