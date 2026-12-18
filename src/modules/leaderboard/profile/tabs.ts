/*
  Author: Runor Ewhro
  description: the own profile's tabs in the address (/me, /me/saved, /me/account), and /me/looks?res=, which opens
               the card look editor.
*/

import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { LB } from '../core/routes'
import { useScope } from '../core/scope'
import { openLooks } from '../viewer/looks'

export type Tab = 'builds' | 'saved' | 'account'
const TABS: Tab[] = ['builds', 'saved', 'account']
const ME = `${LB}/me`
// the Account tab opened on one section
export const accountAt = (section: 'signin' | 'uids') => `${ME}/account?s=${section}`

// the own profile's tab from the address
export function useProfileTab(own: boolean): [Tab, (tab: Tab) => void] {
  const location = useLocation()
  const navigate = useNavigate()
  const { me, session } = useScope()
  const word = own ? location.pathname.slice(ME.length).split('/').filter(Boolean)[0] ?? 'builds' : 'builds'
  // /me/looks?res= opens the card look editor over the builds
  const looks = own && word === 'looks' && session !== 'unknown'
  const account = Boolean(me?.account)
  useEffect(() => {
    if (!looks) return
    const res = new URLSearchParams(location.search).get('res')
    if (!account) { navigate(accountAt('signin'), { replace: true }); return }
    navigate(ME, { replace: true })
    openLooks(res)
  }, [looks, account, location.search, navigate])
  const [local, setLocal] = useState<Tab>('builds')
  const tab = own ? TABS.includes(word as Tab) ? word as Tab : 'builds' : local
  const set = (next: Tab) => {
    if (!own) { setLocal(next); return }
    if (next !== tab) navigate(next === 'builds' ? ME : `${ME}/${next}`, { replace: true })
  }
  return [tab, set]
}
