/*
  Author: Runor Ewhro
  description: displays the block or unblock action for another player.
*/

import { useRef } from 'react'
import { Ban, Ellipsis } from 'lucide-react'
import type { PlayerSocialResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { AnchoredAppPopup, useAppPopup, useAppPopupDismiss } from '@/shared/ui/AppPopup'
import { invalidate, lbKeys } from '../core/api/queries'
import { useScope } from '../core/scope'
import { failed, notify } from '../core/toasts'
import { accountAt } from './tabs'
import { appApi } from '@/application/server/api'
import { appKeys } from '@/application/server/queries'
import { accountMessages } from '@/application/account/messages'

export function More({ refKey, social }: { refKey: string; social: PlayerSocialResponse | null | undefined }) {
  const { me, go } = useScope()
  const menu = useAppPopup()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useAppPopupDismiss({ open: menu.visible, onDismiss: menu.hide, hostRef: trigger, popupRef: popup, returnFocusRef: trigger })
  const blocked = Boolean(social?.blocked)
  const block = () => {
    menu.hide()
    if (!me?.account) { go(accountAt('signin')); return }
    ;(blocked ? appApi.unblock(refKey) : appApi.block(refKey)).then((r) => {
      queryClient.setQueryData(appKeys.blocks(), r)
      queryClient.setQueryData<PlayerSocialResponse>(lbKeys.playerSocial(refKey), (s) => s ? { ...s, blocked: !blocked } : s)
      void invalidate(appKeys.notifications())
      notify(blocked ? accountMessages.unblocked : accountMessages.blocked)
    }, failed)
  }
  return (
    <>
      <button ref={trigger} type="button" className={`act ib${menu.visible ? ' on' : ''}`} aria-label="More" data-l="More" aria-haspopup="menu" aria-expanded={menu.visible}
        onClick={(event) => { event.stopPropagation(); menu.toggle() }}><Ellipsis className="lu" /></button>
      <AnchoredAppPopup visible={menu.visible} open={menu.open} closing={menu.closing} anchorRef={trigger} popupRef={popup}
        preferredPlacement="down" align="end" minHeight={0} offset={8} className="pfm" role="menu" aria-label="More">
        <button type="button" role="menuitem" className="pfm-i warn" onClick={block}><Ban aria-hidden="true" />{blocked ? 'Unblock player' : 'Block player'}</button>
      </AnchoredAppPopup>
    </>
  )
}
