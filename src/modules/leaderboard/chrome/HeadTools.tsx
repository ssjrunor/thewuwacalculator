/*
  Author: Runor Ewhro
  description: opens the card submission form from the header, a shortcut or a pasted link.
*/

import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { Upload } from 'lucide-react'
import { LB } from '../core/routes'
import { isDtblVntTgt } from '@/shared/lib/isEditableEventTarget'
import { Tooltip } from '@/shared/ui/Tooltip'
import { useSession } from '@/application/account/session'
import { syncPins } from '../viewer/pins'
import { syncSaves } from '../viewer/saves'
import { looksLikeCard } from './cardText'
import { openSubmit } from '../viewer/submit'
import { useKeys } from '../core/dom'
import './register'

export function LbHeadTools() {
  const me = useSession((s) => s.me)

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (isDtblVntTgt(event.target)) return
      const text = event.clipboardData?.getData('text') ?? ''
      if (!looksLikeCard(text)) return
      event.preventDefault()
      openSubmit(text.trim())
    }
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  }, [])
  useKeys((event) => {
    if ((event.key !== 'u' && event.key !== 'U') || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    openSubmit()
  })

  // merge local saves and pins after sign-in and skip merging during staff impersonation
  const accountId = me ? me.account?.id ?? null : undefined
  const acting = Boolean(me?.acting)
  const onBoards = useLocation().pathname.startsWith(LB)
  useEffect(() => { if (accountId !== undefined && !acting) void syncSaves(accountId) }, [accountId, acting])
  useEffect(() => { if (accountId !== undefined && (onBoards || !accountId)) void syncPins(accountId, { acting }) }, [accountId, onBoards, acting])

  return (
    <Tooltip content="Submit a build (U)" placement="bottom">
      <button type="button" className="ax-g" aria-label="Submit a build" onClick={() => openSubmit()}>
        <Upload aria-hidden="true" />
      </button>
    </Tooltip>
  )
}
