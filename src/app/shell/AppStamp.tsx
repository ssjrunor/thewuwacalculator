/*
  Author: Runor Ewhro
  description: displays the current app or service status and opens its details.
*/

import { useRtChrmMen } from '@/application/context-menu/routeMenuContext'
import { APP_CONDITION } from '@/data/content/appStatus'

interface AppStampProps {
  // destination for the current route
  go?: () => void
  // a word shown in place of the app's condition, such as a paused leaderboard
  held?: { label: string; hot: boolean } | null
}

export function AppStamp({ go, held = null }: AppStampProps) {
  const rtChrmMenu = useRtChrmMen()
  const label = held?.label ?? APP_CONDITION.label

  return (
    <button
      type="button" className={`ax-stamp${held ? ' is-held' : ''}`}
      onClick={() => (go ? go() : rtChrmMenu.actions.openStatus())}
      aria-label={
        go
          ? `App status: ${label}, patch ${APP_CONDITION.patch}. Read it on this page`
          : `App status: ${label}, patch ${APP_CONDITION.patch}`
      }
    >
      <span className={`ax-stamp__dot${held?.hot ? ' is-bad' : held || !APP_CONDITION.ok ? ' is-warn' : ''}`} aria-hidden="true" />
      <span>{label}</span>
      <span className="ax-stamp__mid" aria-hidden="true">·</span>
      Patch <b>v{APP_CONDITION.patch}</b>
    </button>
  )
}
