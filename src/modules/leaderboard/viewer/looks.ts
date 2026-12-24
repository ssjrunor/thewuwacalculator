/*
  Author: Runor Ewhro
  description: opens the showcase editor for a selected resonator.
*/

import { createStore, useStore } from '@/shared/lib/externalStore'

const open = createStore<{ res: string | null } | null>(null)

export const openLooks = (res: string | null = null) => open.set(() => ({ res }))
export const closeLooks = () => open.set(() => null)
export const useLooks = () => useStore(open)
