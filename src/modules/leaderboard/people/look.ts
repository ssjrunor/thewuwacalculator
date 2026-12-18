/*
  Author: Runor Ewhro
  description: a profile's look in the service's row form (RowLook), computed from the viewer's own profile or draft
               for their rows.
*/

import type { RowLook } from '@/domain/leaderboard/api'
import type { ImageFrame } from '@/domain/leaderboard/documents'

interface LookParts {
  displayName?: string | null
  accent?: string | null
  accent2?: string | null
  avatar?: string | null
  banner?: string | null
  avatarFrame?: ImageFrame | null
  bannerFrame?: ImageFrame | null
}

// null for a plain profile: no accent, banner or angel role
export function lookOf(doc: LookParts | null | undefined, angel: boolean): RowLook | null {
  if (!doc || (!doc.accent && !doc.banner && !angel)) return null
  return { displayName: doc.displayName?.trim() || null, accent: doc.accent ?? null, avatar: doc.avatar ?? null, banner: doc.banner ?? null,
    avatarFrame: doc.avatarFrame ?? null, bannerFrame: doc.bannerFrame ?? null, ...(angel ? { angel: true as const, accent2: doc.accent2 ?? null } : {}) }
}
