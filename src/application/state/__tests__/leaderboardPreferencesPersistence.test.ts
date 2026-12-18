/*
  Author: Runor Ewhro
  description: checks that the leaderboard's view choices persist in their own domain, with a default per choice for
               unknown values.
*/

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { persistedSchema, prssUiLbSlc } from '@/engine/runtime/schema'
import { selectPersisted } from '@/application/state/serialization'
import { useAppStore } from '@/application/state/store'
import { APPSTOREUILB, consumePersist, loadPrssAppS, saveAppState } from '@/application/persistence/storage'
import { makeDefaultLeaderboardPreferences } from '@/domain/entities/leaderboardPreferences'

describe('leaderboard preferences', () => {
  beforeEach(() => {
    useAppStore.getState().resetState()
    consumePersist()
  })

  it('returns defaults for snapshots without preferences', () => {
    const snapshot = structuredClone(selectPersisted(useAppStore.getState())) as unknown as { ui: Record<string, unknown> }
    delete snapshot.ui.leaderboardPreferences
    expect(persistedSchema.parse(snapshot).ui.leaderboardPreferences).toEqual(makeDefaultLeaderboardPreferences())
  })

  it('drops only the unreadable choices', () => {
    const parsed = prssUiLbSlc.parse({
      version: useAppStore.getState().version,
      ui: { leaderboardPreferences: {
        index: { sort: 'gone', attribute: 'fusion' },
        board: { sort: 'cv', statView: 'yes', filters: { 1102: { team: 't1', erMin: 'x' } } },
        profiles: { region: '6' },
      } },
    })
    const prefs = parsed.ui.leaderboardPreferences
    expect(prefs.index).toEqual({ sort: 'score', attribute: 'fusion' })
    expect(prefs.board.sort).toBe('cv')
    expect(prefs.board.statView).toBe(false)
    expect(prefs.board.filters['1102']).toEqual({ team: 't1', weapon: null, region: null, sequence: null, erMin: null, erMax: null })
    expect(prefs.profiles).toEqual({ sort: 'upload', reverse: false, region: '6' })
    expect(prefs.pinned).toEqual(makeDefaultLeaderboardPreferences().pinned)
  })

  it('persists in the leaderboard domain without history', () => {
    const before = useAppStore.getState().history.past.length
    useAppStore.getState().setLbPrefs((p) => ({ ...p, board: { ...p.board, sort: 'er', filters: { 1102: { ...p.board.filters['1102'], team: 't', weapon: null, region: '6', sequence: 2, erMin: 12, erMax: null } } } }))
    expect(consumePersist()).toEqual(['ui.leaderboard'])
    expect(useAppStore.getState().history.past.length).toBe(before)

    const values = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size },
    } as Storage)
    try {
      saveAppState(useAppStore.getState(), { domains: ['ui.leaderboard'] })
      expect(values.has(APPSTOREUILB)).toBe(true)
      const loaded = loadPrssAppS({ includeInventory: false })?.ui.leaderboardPreferences
      expect(loaded?.board.sort).toBe('er')
      expect(loaded?.board.filters['1102']).toEqual({ team: 't', weapon: null, region: '6', sequence: 2, erMin: 12, erMax: null })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
