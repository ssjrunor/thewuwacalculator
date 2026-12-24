/*
  Author: Runor Ewhro
  description: the inbox dropdown of the account's notifications, each drawn and opened by its kind (inboxKinds.tsx).
*/

import { useRef, type RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AnchoredAppPopup, useAppPopupDismiss } from '@/shared/ui/AppPopup'
import type { NotificationItem } from '@/domain/app/api'
import { useNavX } from '@/shared/navigation/useNavX'
import { queryClient } from '@/shared/lib/queryClient'
import { agoText } from '@/shared/lib/timeText'
import { errorText } from '@/application/server/errors'
import { appApi } from '@/application/server/api'
import { appKeys, appq } from '@/application/server/queries'
import { refreshMe } from './session'
import { accountPlaces } from './places'
import { KINDS } from './inboxKinds'

function Row({ n, onOpen }: { n: NotificationItem; onOpen: (n: NotificationItem) => void }) {
  const kind = KINDS.get(n.kind)
  if (!kind) return null
  const face = kind.face?.(n) ?? null
  const Glyph = kind.glyph
  return (
    <button type="button" className={`lbi-row${n.read ? '' : ' new'}${kind.bad ? ' bad' : ''}`} onClick={() => onOpen(n)}>
      <span className="lbi-ic">
        {face ? <img src={face} alt="" /> : <Glyph aria-hidden="true" />}
        {face ? <i><Glyph aria-hidden="true" /></i> : null}
      </span>
      <span className="lbi-tx">{kind.line(n)}</span>
      <time dateTime={new Date(n.at).toISOString()}>{agoText(n.at)}</time>
    </button>
  )
}

export function Inbox({ open: shown, host, trigger, onClose }: {
  open: boolean
  host: RefObject<HTMLElement | null>
  trigger: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const navigate = useNavX()
  const popup = useRef<HTMLDivElement | null>(null)
  // refetch on every open while the last data shows
  const inbox = useQuery({ ...appq.notifications(), enabled: shown })
  const items = inbox.data?.notifications ?? null
  const error = inbox.error && !inbox.data ? errorText(inbox.error) : null
  useAppPopupDismiss({ open: shown, onDismiss: onClose, hostRef: host, popupRef: popup, returnFocusRef: trigger, pointerEvent: 'mousedown' })

  const read = (ids?: string[]) => {
    queryClient.setQueryData(appKeys.notifications(), (r: typeof inbox.data) => r
      ? { ...r, notifications: r.notifications.map((n) => !ids || ids.includes(n.id) ? { ...n, read: true } : n) } : r)
    void appApi.readNotifications(ids).then(() => refreshMe(), () => undefined)
  }
  const open = (n: NotificationItem) => {
    if (!n.read) read([n.id])
    onClose()
    const kind = KINDS.get(n.kind)
    navigate(kind ? kind.to(n) : accountPlaces().home())
  }

  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const today = items?.filter((n) => n.at >= startOfToday) ?? []
  const earlier = items?.filter((n) => n.at < startOfToday) ?? []
  const unread = items?.filter((n) => !n.read).length ?? 0

  return (
    <AnchoredAppPopup visible={shown} open={shown} anchorRef={trigger} popupRef={popup} portalClassName="ax-menu" align="end"
      maxHeight={560} className="app-popup--chrome lbi-pop" role="dialog" aria-label="Inbox">
      <div className="lbi-h">
        <h4>Inbox</h4>{unread ? <span className="lbi-ct">{unread}</span> : null}
        <button type="button" disabled={!unread} onClick={() => read()}>Mark all read</button>
      </div>
      <div className="lbi-list">
        {error ? <p className="lbi-none">{error}</p>
          : !items ? <p className="lbi-none">loading...</p>
          : !items.length ? <p className="lbi-none">all quiet here</p>
          : <>
            {today.length ? <><h6>Today</h6>{today.map((n) => <Row key={n.id} n={n} onOpen={open} />)}</> : null}
            {earlier.length ? <><h6>Earlier</h6>{earlier.map((n) => <Row key={n.id} n={n} onOpen={open} />)}</> : null}
          </>}
      </div>
    </AnchoredAppPopup>
  )
}
