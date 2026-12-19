/*
  Author: Runor Ewhro
  description: persists the beta notice acknowledgement for the local calendar day, and tracks whether the notice is
               open, for other first-visit notices to wait on.
*/

const BETA_NOTICE_STORE = 'seen-beta-notice-day'

// local date components expire the acknowledgement at local midnight
function dayKey(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function isBetaNoticeAcknowledgedToday(now = new Date()): boolean {
  try {
    return localStorage.getItem(BETA_NOTICE_STORE) === dayKey(now)
  } catch {
    return false
  }
}

export function acknowledgeBetaNotice(now = new Date()): void {
  try {
    localStorage.setItem(BETA_NOTICE_STORE, dayKey(now))
  } catch {
    // a blocked storage write does not prevent entry after acknowledgement
  }
}

// the beta build shows the notice until it is acknowledged for the day; the build score warning (ScoreWarning.tsx)
// waits for it to close
let open = import.meta.env.MODE === 'beta' && !isBetaNoticeAcknowledgedToday()
const listeners = new Set<() => void>()

export const isBetaNoticeOpen = (): boolean => open

export function closeBetaNotice(): void {
  if (!open) return
  open = false
  for (const listener of listeners) listener()
}

export function subscribeBetaNotice(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
