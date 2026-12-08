/*
  Author: Runor Ewhro
  description: the card look editor's opener: Customize on an opened build and the profile's Card looks open it, on
               one resonator or the first.
*/

import { useSyncExternalStore } from 'react'

export type LooksOpen = { res: string | null }

let open: LooksOpen | null = null
const listeners = new Set<() => void>()
const set = (next: LooksOpen | null) => { open = next; listeners.forEach((fn) => fn()) }
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

export const openLooks = (res: string | null = null) => set({ res })
export const closeLooks = () => set(null)
export const useLooks = () => useSyncExternalStore(subscribe, () => open)
