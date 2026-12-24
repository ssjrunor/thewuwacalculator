/*
  Author: Runor Ewhro
  description: an account's profile address, /leaderboard/p/<slug>, made from the profile's shown name.
*/

// the slug is the name's latin letters and digits, lowercase without accents, or its own script's when it has none,
//   with other runs as one dash, and -2, -3 and so on when another account has it
// a renamed account's older slug redirects for a while (services/app/src/platform/features/account/people.ts
//   accountSlug)

const SLUG_MAX = 32
// the slug for a name without usable letters or digits
export const SLUG_FALLBACK = 'player'

// a name made safe for an address, or the fallback word
export function slugOf(name: string | null | undefined): string {
  const folded = (name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC').toLowerCase()
  const kept = /[a-z]/.test(folded) ? /[^a-z0-9]+/g : /[^\p{L}\p{N}]+/gu
  const plain = folded.replace(kept, '-').replace(/^-+|-+$/g, '')
  const cut = Array.from(plain).slice(0, SLUG_MAX).join('').replace(/-+$/, '')
  return cut || SLUG_FALLBACK
}

// the slug of an address segment, case folded to match the output of slugOf
export const slugOfSegment = (segment: string): string => segment.normalize('NFKC').toLowerCase()
