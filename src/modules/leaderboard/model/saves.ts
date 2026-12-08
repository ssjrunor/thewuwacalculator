/*
  Author: Runor Ewhro
  description: builds saved in this browser while signed out. they show in Saved on the viewer's profile like an
               account's, and merge into the account at the next sign-in, after which the account stores them.
*/

import { useSyncExternalStore } from 'react'
import type { BookmarksResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../api/client'
import { lbKeys } from '../api/queries'

export type SavedBuild = BookmarksResponse['builds'][number]

const KEY = 'lb-saves-v1'
// the service stores up to this many on an account
export const SAVE_CAP = 500
const EMPTY: SavedBuild[] = []
let current: SavedBuild[] = read()
const listeners = new Set<() => void>()

function read(): SavedBuild[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as SavedBuild[] | null
    return Array.isArray(value) ? value.filter((b) => typeof b?.buildId === 'string') : EMPTY
  } catch { return EMPTY }
}

function write(next: SavedBuild[]) {
  current = next
  // storage can be blocked; saves then last as long as the page
  try { if (next.length) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY) } catch { /* see above */ }
  for (const listener of listeners) listener()
}

// this browser's saved builds, newest first
export function useLocalSaves(): SavedBuild[] {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => current, () => EMPTY)
}

export const savedHere = (saves: SavedBuild[], buildId: string) => saves.some((b) => b.buildId === buildId)

// saves or unsaves a build in this browser; returns whether it is saved now, or null when the list is full
export function toggleLocalSave(build: Omit<SavedBuild, 'at'>): boolean | null {
  if (savedHere(current, build.buildId)) { write(current.filter((b) => b.buildId !== build.buildId)); return false }
  if (current.length >= SAVE_CAP) return null
  write([{ ...build, at: Date.now() }, ...current])
  return true
}

export const dropLocalSave = (buildId: string) => write(current.filter((b) => b.buildId !== buildId))

let merging: string | null = null
// on a signed-in session, moves this browser's saves onto the account; the copy here stays until the service accepts
// it
export async function syncSaves(accountId: string | null): Promise<void> {
  if (!accountId || !current.length || merging === accountId) return
  merging = accountId
  const sent = current
  try {
    const r = await lbApi.importSaves({ builds: sent.map((b) => ({ buildId: b.buildId, at: b.at })) })
    // saves made while the merge was out stay for the next one
    write(current.filter((b) => !sent.some((s) => s.buildId === b.buildId)))
    queryClient.setQueryData(lbKeys.bookmarks(), r)
    void queryClient.invalidateQueries({ queryKey: ['lb', 'build-social'] })
  } catch { /* the copy here stands until the next sign-in */ } finally { merging = null }
}
