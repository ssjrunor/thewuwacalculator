/*
  Author: Runor Ewhro
  description: the app's profile document: a person's name, signature, links, accents, avatar and banner with their
               framing, and privacy, one per account across every uid. images are uploaded media referenced by id;
               outside urls are rejected. stored through the documents registry (domain/leaderboard/documents.ts).
*/

import * as z from 'zod/mini'

// an uploaded image, by its id; it shows publicly only once a moderator approves it
const mediaId = z.string().check(z.regex(/^[0-9a-f-]{36}$/))
// card image field prefix: `media:<id>` (or empty), restricting the app's image fields to uploaded media
export const MEDIA_REF = 'media:'
export const mediaRefId = (value: string | null): string | null =>
  value?.startsWith(MEDIA_REF) ? value.slice(MEDIA_REF.length) : null

const text = (max: number) => z.string().check(z.trim(), z.maxLength(max))
const hex = z.string().check(z.regex(/^#[0-9a-f]{6}$/i))

// an uploaded image's position in every frame showing it. the image stays whole and covers each frame, with the
// image's x%, y% point at the frame's x%, y% (as object-position reads it) and zoomed around that point, so one
// framing fits frames of any shape
const imageFrame = z.object({
  x: z.number().check(z.minimum(0), z.maximum(100)),
  y: z.number().check(z.minimum(0), z.maximum(100)),
  zoom: z.number().check(z.minimum(1), z.maximum(4)),
})

// as long as a Discord display name, which fills an empty one (fillProfile). counted in characters: a styled letter
// or an emoji is one, though it takes two places in a string
export const DISPLAY_NAME_MAX = 32
export const clipDisplayName = (name: string): string => [...name].slice(0, DISPLAY_NAME_MAX).join('')
const displayNameFits = z.check<string>((ctx) => {
  if ([...ctx.value].length > DISPLAY_NAME_MAX) {
    ctx.issues.push({ code: 'too_big', origin: 'string', maximum: DISPLAY_NAME_MAX, inclusive: true, input: ctx.value })
  }
})

export const profileDocSchema = z.object({
  // the person's name, which replaces the in-game names on display; the uids and in-game names stay on record
  displayName: z.optional(z.string().check(z.trim(), z.minLength(1), displayNameFits)),
  bio: z.optional(text(280)),
  links: z._default(z.array(z.object({
    label: z.string().check(z.trim(), z.minLength(1), z.maxLength(24)),
    url: z.url({ protocol: /^https$/ }),
  })).check(z.maxLength(4)), []),
  accent: z.optional(hex),
  // an angel's second accent, the end of the premium look's gradient from the first; ignored on other profiles
  accent2: z.optional(hex),
  avatar: z.optional(mediaId),
  banner: z.optional(mediaId),
  // avatar and banner framing; unset uses each frame's default
  avatarFrame: z.optional(imageFrame),
  bannerFrame: z.optional(imageFrame),
  // visibility of everything beyond the shown builds to others; owners see everything
  privacy: z._default(z.object({
    // how many accounts follow this player
    followers: z._default(z.boolean(), true),
  }), { followers: true }),
})

export type ProfileDoc = z.infer<typeof profileDocSchema>
export type ImageFrame = z.infer<typeof imageFrame>
