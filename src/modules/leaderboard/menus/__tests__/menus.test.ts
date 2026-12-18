/*
  Author: Runor Ewhro
  description: checks the leaderboard build menu for an owner, a visitor and the boards index, and the builds without
               a share address.
*/

import { describe, expect, it, vi } from 'vitest'
import type { MenuEntry, MenuItem } from '@/shared/ui/CtxMenu.tsx'
import { normalizeMenuEntries } from '@/application/context-menu/menuContributions'
import type { Row } from '../../core/rows'
import { buildEntries, type BuildAct, type BuildState } from '../menus'

const row = (over: Partial<Row> = {}): Row => ({
  buildId: 'b1', resonatorId: '1205', formId: '1205', rank: 3, total: 40, uid: '700000001', name: 'Mika', region: 'NA',
  sequence: 0, score: 101.2, damage: 1, dpr: 1, scenario: null, stats: null, sets: [], at: 0, ...over,
} as Row)

const act = (): BuildAct => ({
  go: vi.fn(), newTab: vi.fn(), copy: vi.fn(), toggle: vi.fn(), playerTo: () => '/leaderboard/player/700000001',
  pinPlayer: vi.fn(), pinBoard: vi.fn(), save: vi.fn(), report: vi.fn(), hide: vi.fn(), remove: vi.fn(),
})
const NONE: BuildState = { saved: false, playerPinned: false, boardPinned: false }
const items = (entries: MenuEntry[]) => normalizeMenuEntries(entries).filter((e): e is MenuItem => e.type !== 'separator')
const ids = (entries: MenuEntry[]) => items(entries).map((e) => e.id)

describe('build menu', () => {
  it('shows a visitor save and report, with the player as a submenu', () => {
    const entries = buildEntries(row(), { open: false, mine: false }, NONE, act())
    expect(ids(entries)).toEqual(['build:toggle', 'build:tab', 'build:copy', 'build:player', 'build:save', 'build:report'])
    const player = items(entries).find((e) => e.id === 'build:player')
    expect(Array.isArray(player?.submenu) && player.submenu.map((e) => e.type === 'separator' ? '-' : e.label))
      .toEqual(['Open profile', 'Open in new tab', 'Copy link', 'Pin player'])
  })

  it('shows the owner hide and delete, without save and report', () => {
    const got = ids(buildEntries(row(), { open: true, mine: true }, NONE, act()))
    expect(got).toContain('build:hide')
    expect(got).toContain('build:delete')
    expect(got).not.toContain('build:report')
    expect(got).not.toContain('build:save')
    expect(items(buildEntries(row(), { open: true, mine: true }, NONE, act()))[0].label).toBe('Close build')
  })

  it('returns no address for a hidden or unverified build', () => {
    for (const over of [{ hidden: true }, { verified: false }]) {
      const got = ids(buildEntries(row(over), { open: false, mine: true }, NONE, act()))
      expect(got).not.toContain('build:copy')
      expect(got).not.toContain('build:tab')
    }
  })

  it('omits the player on their own list and for anonymous players', () => {
    expect(ids(buildEntries(row(), { open: false, mine: false, self: true }, NONE, act()))).not.toContain('build:player')
    expect(ids(buildEntries(row({ anonymous: true }), { open: false, mine: false }, NONE, act()))).not.toContain('build:player')
  })

  it('opens the board from the boards index, and switches pin and save labels with state', () => {
    const a = act()
    const entries = items(buildEntries(row(), { open: false, mine: false, res: true, opensBoard: true }, { saved: true, playerPinned: true, boardPinned: true }, a))
    expect(entries[0].label).toBe('Open board')
    entries[0].onSelect?.({} as never)
    expect(a.toggle).toHaveBeenCalledWith('b1')
    expect(entries.find((e) => e.id === 'board:1205:pin')?.label).toBe('Unpin board')
    expect(entries.map((e) => e.id)).not.toContain('build:save')
    const visitor = items(buildEntries(row(), { open: false, mine: false, res: true }, { saved: true, playerPinned: true, boardPinned: false }, act()))
    expect(visitor.find((e) => e.id === 'build:save')?.label).toBe('Unsave')
    const board = visitor.find((e) => e.id === 'build:board')
    expect(Array.isArray(board?.submenu) && board.submenu.some((e) => e.type !== 'separator' && e.label === 'Pin board')).toBe(true)
  })
})
