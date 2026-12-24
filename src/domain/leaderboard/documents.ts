/*
  Author: Runor Ewhro
  description: validates versioned profile, showcase, featured build and saved view documents.
*/

import * as z from 'zod/mini'
import { showcaseCardSchema } from './showcaseCard'
import { mediaRefId, profileDocSchema, type ProfileDoc } from '../app/profile'

// ordered list of builds from the same profile, separate from pins on the follower's account
export const featuredDocSchema = z.object({
  builds: z._default(z.array(z.string().check(z.maxLength(64))).check(z.maxLength(6)), []),
})

// showcase card settings with uploaded images and no custom CSS
export const cardDocSchema = showcaseCardSchema.check(
  z.refine((card) => card.style.customCss == null, 'custom css is not stored on the leaderboard'),
  z.refine((card) => [card.style.portraitImage, card.style.backdropImage]
    .every((image) => image == null || /^media:[0-9a-f-]{36}$/.test(image)), 'card images must be uploaded media'),
)

const boardViewSchema = z.object({
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(32)),
  resonatorId: z.string().check(z.regex(/^\d{4}$/)),
  // board filters keyed by query parameter
  team: z.optional(z.string().check(z.regex(/^\d{4}(-\d{4}){2}$/))),
  member: z.optional(z.string().check(z.regex(/^\d{4}$/))),
  weapon: z.optional(z.string().check(z.regex(/^\d{8}$/))),
  sequence: z.optional(z.number().check(z.int(), z.minimum(0), z.maximum(6))),
  region: z.optional(z.string().check(z.regex(/^\d$/))),
})

// an account's saved board views, in its order
export const viewsDocSchema = z.object({
  views: z._default(z.array(boardViewSchema).check(z.maxLength(30)), []),
})

export type FeaturedDoc = z.infer<typeof featuredDocSchema>
export type CardDoc = z.infer<typeof cardDocSchema>
export type CardStyle = CardDoc['style']
export type ViewsDoc = z.infer<typeof viewsDocSchema>
export type BoardView = ViewsDoc['views'][number]

// a card document's owner: the account's resonator, `accountId:resonatorId`
export const loadoutKey = (accountId: string, resonatorId: string) => `${accountId}:${resonatorId}`

// owner type, schema version, migration steps and moderation policy for each document kind
export const DOCUMENTS = {
  profile: { owner: 'account', version: 1, schema: profileDocSchema, reviewed: true },
  featured: { owner: 'account', version: 1, schema: featuredDocSchema, reviewed: false },
  card: { owner: 'loadout', version: 1, schema: cardDocSchema, reviewed: true },
  views: { owner: 'account', version: 1, schema: viewsDocSchema, reviewed: false },
} as const

// the kinds moderators review
export const REVIEWED_KINDS = (Object.keys(DOCUMENTS) as Array<keyof typeof DOCUMENTS>).filter((kind) => DOCUMENTS[kind].reviewed)

export type DocumentKind = keyof typeof DOCUMENTS
export const isDocumentKind = (value: string): value is DocumentKind => Object.hasOwn(DOCUMENTS, value)

export type AnyDoc = ProfileDoc | FeaturedDoc | CardDoc | ViewsDoc

// media ids a document shows, used by public reads to withhold unapproved images
export function documentMedia(kind: DocumentKind, body: AnyDoc): string[] {
  if (kind === 'profile') {
    const doc = body as ProfileDoc
    return [doc.avatar, doc.banner].filter((id): id is string => id != null)
  }
  if (kind === 'card') {
    const doc = body as CardDoc
    return [mediaRefId(doc.style.portraitImage), mediaRefId(doc.style.backdropImage)].filter((id): id is string => id != null)
  }
  return []
}


// parse the current schema with defaults and return null for invalid documents
export function readDocument(kind: DocumentKind, version: number, json: string): AnyDoc | null {
  if (version !== DOCUMENTS[kind].version) return null
  const result = DOCUMENTS[kind].schema.safeParse(JSON.parse(json))
  return result.success ? result.data : null
}

// the public view of a document, with unapproved images removed
export function withApprovedMedia<T extends AnyDoc>(kind: DocumentKind, body: T, approved: Set<string>): T {
  if (kind === 'profile') {
    const doc = body as ProfileDoc
    return { ...doc, avatar: doc.avatar && approved.has(doc.avatar) ? doc.avatar : undefined,
      banner: doc.banner && approved.has(doc.banner) ? doc.banner : undefined } as T
  }
  if (kind === 'card') {
    const doc = body as CardDoc
    const keep = (image: string | null) => { const id = mediaRefId(image); return id && approved.has(id) ? image : null }
    return { ...doc, style: { ...doc.style, portraitImage: keep(doc.style.portraitImage), backdropImage: keep(doc.style.backdropImage) } } as T
  }
  return body
}
