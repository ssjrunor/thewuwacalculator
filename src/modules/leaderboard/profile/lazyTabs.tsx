/*
  Author: Runor Ewhro
  description: the lazily loaded parts of the own profile (the editor and the Account tab) and their loading state.
*/

import { lazy } from 'react'

export const ProfileEditor = lazy(async () => ({ default: (await import('./ProfileEditor')).ProfileEditor }))
export const AccountTab = lazy(async () => ({ default: (await import('./account/AccountTab')).AccountTab }))
export const GuestAccount = lazy(async () => ({ default: (await import('./account/AccountTab')).GuestAccount }))

export const tabLoading = <div className="empty">loading...</div>
