/*
  Author: Runor Ewhro
  description: how each kind of notification shows in the inbox (Inbox.tsx): the platform's own (images, sanctions,
               appeals, moved uids), and the kinds a feature sends, which it registers when it loads. a separate
               module from the inbox, so registering does not load it.
*/

import type { ReactNode } from 'react'
import { ImageIcon, Shield, Unlink, type LucideIcon } from 'lucide-react'
import type { NotificationItem, NotificationKind } from '@/domain/app/api'
import { monthDay } from '@/shared/lib/timeText'
import { accountPlaces } from './places'

type Data = Record<string, unknown> | null
export const num = (d: Data, key: string) => typeof d?.[key] === 'number' ? d[key] as number : null
export const str = (d: Data, key: string) => typeof d?.[key] === 'string' ? d[key] as string : null

// how one kind of notification shows: its glyph, whether it is bad news, its line, a picture for its subject, and the
// page it opens
export interface InboxKind {
  glyph: LucideIcon
  bad?: boolean
  line: (n: NotificationItem) => ReactNode
  face?: (n: NotificationItem) => string | null
  to: (n: NotificationItem) => string
}

export const KINDS = new Map<NotificationKind, InboxKind>([
  ['media', { glyph: ImageIcon, to: () => accountPlaces().home(),
    line: (n) => { const d = n.data as Data; return <>your {str(d, 'purpose') ?? 'image'} was {str(d, 'status') === 'approved' ? 'approved' : 'rejected'}</> } }],
  ['sanction', { glyph: Shield, bad: true, to: () => accountPlaces().account('status'),
    line: (n) => {
      const d = n.data as Data
      const kind = str(d, 'kind'), until = num(d, 'expiresAt'), reason = str(d, 'reason')
      const what = kind === 'warn' ? 'a warning was issued on your account' : kind === 'ban' ? 'your account is banned'
        : `${kind === 'mute' ? 'muted' : 'suspended'}${until ? ` until ${monthDay(until)}` : ''}`
      return <>{what}{reason ? <q>{reason}</q> : null}</>
    } }],
  ['appeal', { glyph: Shield, to: () => accountPlaces().account('status'),
    line: (n) => { const d = n.data as Data; return <>{str(d, 'status') === 'granted' ? 'appeal granted, the sanction is lifted' : 'appeal denied, the sanction stays'}{str(d, 'response') ? <q>{str(d, 'response')}</q> : null}</> } }],
  ['uid_moved', { glyph: Unlink, bad: true, to: () => accountPlaces().home(),
    line: (n) => <>UID <b>{str(n.data as Data, 'uid') ?? ''}</b> was claimed elsewhere and is no more linked to your account</> }],
])

// the kinds a feature sends, drawn and opened by its own rules
export function registerInboxKinds(kinds: Partial<Record<NotificationKind, InboxKind>>) {
  for (const [kind, shown] of Object.entries(kinds) as Array<[NotificationKind, InboxKind]>) KINDS.set(kind, shown)
}

