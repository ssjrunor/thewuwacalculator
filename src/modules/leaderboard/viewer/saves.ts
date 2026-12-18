/*
  Author: Runor Ewhro
  description: builds saved in this browser while signed out. they show in the viewer's Saved tab, and merge into the
               account at the next sign-in.
*/

import type { BookmarksResponse } from '@/domain/leaderboard/api'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { lbKeys } from '../core/api/queries'
import { readLocal, writeLocal } from '../core/local'
import { createStore, useStore } from '../core/store'

export type SavedBuild = BookmarksResponse['builds'][number]

const KEY = 'lb-saves-v1'
// the service's limit of saves per account
export const SAVE_CAP = 500
const EMPTY: SavedBuild[] = []
const kept = readLocal<SavedBuild[] | null>(KEY, null)
const saves = createStore<SavedBuild[]>(Array.isArray(kept) ? kept.filter((b) => typeof b?.buildId === 'string') : EMPTY)

function write(next: SavedBuild[]) {
  writeLocal(KEY, next.length ? next : null)
  saves.set(() => next)
}

// this browser's saved builds, newest first
export const useLocalSaves = (): SavedBuild[] => useStore(saves, undefined, () => EMPTY)

// the current saves, for code that reads them once (a menu opening)
export const getLocalSaves = (): SavedBuild[] => saves.get()

export const savedHere = (list: SavedBuild[], buildId: string) => list.some((b) => b.buildId === buildId)

// saves or unsaves a build in this browser; returns whether it is saved, or null when the list is full
export function toggleLocalSave(build: Omit<SavedBuild, 'at'>): boolean | null {
  if (savedHere(saves.get(), build.buildId)) { write(saves.get().filter((b) => b.buildId !== build.buildId)); return false }
  if (saves.get().length >= SAVE_CAP) return null
  write([{ ...build, at: Date.now() }, ...saves.get()])
  return true
}

export const dropLocalSave = (buildId: string) => write(saves.get().filter((b) => b.buildId !== buildId))

let merging: string | null = null
// on a signed-in session, merge this browser's saves into the account, and delete the local copy once the service
// accepts it
export async function syncSaves(accountId: string | null): Promise<void> {
  if (!accountId || !saves.get().length || merging === accountId) return
  merging = accountId
  const sent = saves.get()
  try {
    const r = await lbApi.importSaves({ builds: sent.map((b) => ({ buildId: b.buildId, at: b.at })) })
    // saves made during the merge remain for the next one
    write(saves.get().filter((b) => !sent.some((s) => s.buildId === b.buildId)))
    queryClient.setQueryData(lbKeys.bookmarks(), r)
    void queryClient.invalidateQueries({ queryKey: lbKeys.every('build-social') })
  } catch { /* the local copy remains until the next sign-in */ } finally { merging = null }
}
