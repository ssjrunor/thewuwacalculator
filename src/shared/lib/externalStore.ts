/*
  Author: Runor Ewhro
  description: a small external store for state outside React (the viewer, pins, saves, the submit sheet, the profile
               draft). useStore renders a component again only when its selected value changes.
*/

import { useSyncExternalStore } from 'react'

interface Store<T> {
  get: () => T
  // a patch for an object store, or an updater from the current value
  set: (next: Partial<T> | ((current: T) => T)) => void
  subscribe: (listener: () => void) => () => void
}

export function createStore<T>(initial: T): Store<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next) {
      const was = value
      value = typeof next === 'function' ? next(value)
        : typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value, ...next } : next as T
      if (value !== was) listeners.forEach((fn) => fn())
    },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

// the store's value, or the part `pick` selects; `server` is the value before hydration
export function useStore<T, U = T>(store: Store<T>, pick: (value: T) => U = (value) => value as unknown as U, server?: () => U): U {
  return useSyncExternalStore(store.subscribe, () => pick(store.get()), server)
}
