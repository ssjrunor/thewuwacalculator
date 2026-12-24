/*
  Author: Runor Ewhro
  description: handles leaderboard notifications and cleanup when the viewer's session changes.
*/

import type { ActRequest, MeResponse } from '@/domain/app/api'
import { can } from '@/domain/app/permissions'
import { startActing } from '@/application/account/session'
import { invalidateLb } from '../core/api/queries'
import { LB } from '../core/routes'
import { notify } from '../core/toasts'

// refresh leaderboard queries after changes to the viewer's profile or builds
export function changed(message?: string) {
  void invalidateLb()
  if (message) notify(message)
}

// acts as an account or uid, landing on their leaderboard profile
export const actAsPlayer = (target: Omit<ActRequest, 'return'>) => startActing(target, `${LB}/me`)

// staff who moderate cards skip the bot check on submissions, and not on card logins
export const skipsSubmitCheck = (me: MeResponse | null | undefined) => can(me?.account?.roles ?? [], 'lb.cards.moderate')
