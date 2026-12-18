/*
  Author: Runor Ewhro
  description: describes the viewer's sanctions: a suspension or ban blocks the account, and a mute blocks its writes.
*/

import type { MeResponse, OwnSanction } from '@/domain/leaderboard/api'
import { fmtUid } from '../core/text'

export const KIND: Record<OwnSanction['kind'], string> = { warn: 'Warning', mute: 'Mute', suspend: 'Suspension', ban: 'Ban' }

// whether a sanction is in force: not lifted and not expired
export const running = (s: OwnSanction, now: number) => s.liftedAt == null && (s.expiresAt == null || s.expiresAt > now)
// the shown name of a sanction's subject
export const covers = (s: OwnSanction) => s.subjectKind === 'uid' ? `UID ${fmtUid(s.subjectId)}` : 'This account'

type Trouble = 'banned' | 'suspended' | 'muted' | null

// the sanction that stops or mutes the viewer; null for a warning only
export function troubleOf(me: MeResponse | null, sanctions: OwnSanction[] | null | undefined, now = Date.now()): Trouble {
  const stop = me?.account?.suspension
  if (stop) return stop.kind === 'ban' ? 'banned' : 'suspended'
  return sanctions?.some((s) => s.kind === 'mute' && running(s, now)) ? 'muted' : null
}

export const TROUBLE_WORD: Record<Exclude<Trouble, null>, string> = { banned: 'Banned', suspended: 'Suspended', muted: 'Muted' }
