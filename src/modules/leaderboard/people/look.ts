/*
  Author: Runor Ewhro
  description: resolves the profile settings used in leaderboard rows.
*/

import type { RowLook } from '@/domain/app/api'
import type { ImageFrame } from '@/domain/app/profile'

interface LookParts {
  displayName?: string | null
  accent?: string | null
  accent2?: string | null
  avatar?: string | null
  banner?: string | null
  avatarFrame?: ImageFrame | null
  bannerFrame?: ImageFrame | null
}

// null for profiles without an accent, banner or Angel role
export function lookOf(doc: LookParts | null | undefined, angel: boolean): RowLook | null {
  if (!doc || (!doc.accent && !doc.banner && !angel)) return null
  return { displayName: doc.displayName?.trim() || null, accent: doc.accent ?? null, avatar: doc.avatar ?? null, banner: doc.banner ?? null,
    avatarFrame: doc.avatarFrame ?? null, bannerFrame: doc.bannerFrame ?? null, ...(angel ? { angel: true as const, accent2: doc.accent2 ?? null } : {}) }
}
