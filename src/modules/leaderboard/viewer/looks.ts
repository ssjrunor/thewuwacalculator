/*
  Author: Runor Ewhro
  description: opens the card look editor on one resonator or the first, from an opened build or the profile.
*/

import { createStore, useStore } from '../core/store'

const open = createStore<{ res: string | null } | null>(null)

export const openLooks = (res: string | null = null) => open.set(() => ({ res }))
export const closeLooks = () => open.set(() => null)
export const useLooks = () => useStore(open)
