/*
  Author: Runor Ewhro
  description: upload image size limits by purpose. the app scales an image to
               `fit` (its longest side, whole and uncropped, since every surface
               crops with object-fit) and saves it as webp before upload. an
               animated gif is uploaded unscaled where `animated` allows one. the
               service enforces `side` and `bytes` on every stored image.
*/

import type { MediaPurpose } from './api'

export interface MediaLimit {
  // the longest side the app scales an image down to before upload
  fit: number
  // the longest side the service stores
  side: number
  // the most bytes the service stores
  bytes: number
  // whether a gif is stored as it is, with its frames
  animated: boolean
}

export const MEDIA_LIMITS: Readonly<Record<MediaPurpose, MediaLimit>> = {
  // shown at most 72 css px square, so 1024 leaves room for any crop at 3x
  avatar: { fit: 1024, side: 2048, bytes: 6 << 20, animated: true },
  // behind the whole profile band (73rem wide, as tall as its content), the hover card and the row namecards
  banner: { fit: 3200, side: 4096, bytes: 6 << 20, animated: true },
  // a showcase card's portrait or backdrop, on a 992x720 card, which is saved as one still image
  card: { fit: 2400, side: 4096, bytes: 4 << 20, animated: false },
}

// the most bytes, in whole megabytes, for messages
export const megabytes = (purpose: MediaPurpose): number => MEDIA_LIMITS[purpose].bytes >> 20

// the shape of a build card image: 16:9 within `skew`, and no narrower than the card reader reads
// (engine/echoParser/cardRegions.ts) or wider than twice the size kuro draws one
export const CARD_IMAGE = { aspect: 16 / 9, skew: .01, minWidth: 1120, maxWidth: 3840 } as const
