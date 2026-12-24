/*
  Author: Runor Ewhro
  description: checks the rollout governor's control law: budgets grow while nothing saturates, halve on each signal
               down to the floor, stay inside the profile, and report the bottleneck; and the run's progress and
               estimate.
*/

import { describe, expect, it } from 'vitest'
import type { BoardReport } from '../../src/leaderboard/shared/governor.ts'
import { budgetOf, decide, firstControl, PROFILES, type BoardInput } from '../../src/leaderboard/features/rulesets/governor/control.ts'
import { emptyProgress, estimateOf, progressed, windowFor } from '../../src/leaderboard/features/rulesets/governor/phases.ts'

const STALL = 30 * 60_000

const reportOf = (fields: Partial<BoardReport> = {}): BoardReport => ({ resonator: 1, open: 1_000, oldestMs: 0, done: 0, busyMs: 2_000,
  spanMs: 10_000, outbox: 0, d1Batches: 0, d1Ms: 0, d1Errors: 0, standings: false, retiring: false, ...fields })

const inputOf = (fields: Partial<BoardInput> = {}, report: Partial<BoardReport> = {}): BoardInput =>
  ({ control: firstControl('window'), report: reportOf(report), doneDelta: 100, overloaded: 0, failed: 0, ...fields })

const one = (input: BoardInput, errors = 0) => decide('window', new Map([[1, input]]), errors, STALL, 1_000)

describe('rollout governor control', () => {
  it('grows a board that uses its budget, and leaves the budget of one that does not unchanged', () => {
    expect(one(inputOf()).controls.get(1)!.openJobs).toBe(1_500)
    expect(one(inputOf({}, { open: 100 })).controls.get(1)!.openJobs).toBe(1_000)
    expect(one(inputOf()).bottleneck).toBe('none')
  })

  it('halves on each saturation signal and reports it', () => {
    expect(one(inputOf({ overloaded: 2 }))).toMatchObject({ bottleneck: 'board 1' })
    expect(one(inputOf({}, { busyMs: 9_500 })).controls.get(1)).toMatchObject({ openJobs: 500, reason: 'busy' })
    expect(one(inputOf({}, { oldestMs: STALL * 0.6 })).controls.get(1)).toMatchObject({ openJobs: 500, reason: 'stalling' })
    // d1 also halves the outbox rounds, and outranks a busy board
    const d1 = one(inputOf({}, { d1Batches: 2, d1Ms: 4_000, busyMs: 9_500 }))
    expect(d1.controls.get(1)).toMatchObject({ openJobs: 500, outboxRounds: 20 })
    expect(d1.bottleneck).toBe('d1')
  })

  it('halves every board on scorer errors above the rate', () => {
    expect(one(inputOf({ doneDelta: 100 }), 10)).toMatchObject({ bottleneck: 'scorer errors' })
    expect(one(inputOf({ doneDelta: 100 }), 10).controls.get(1)!.openJobs).toBe(500)
    // a few errors at low volume leave the budgets unchanged
    expect(one(inputOf({ doneDelta: 10 }), 2).controls.get(1)!.openJobs).toBe(1_500)
  })

  it('leaves every budget unchanged when the scorer is the limit', () => {
    const decision = one(inputOf({}, { oldestMs: STALL * 0.3, busyMs: 1_000 }))
    expect(decision.bottleneck).toBe('scorer')
    expect(decision.controls.get(1)!.openJobs).toBe(1_000)
  })

  it('stays between the floor and ceiling and records the time at the floor', () => {
    let control = firstControl('window')
    for (let tick = 0; tick < 20; tick++) control = one(inputOf({ control }, { open: control.openJobs })).controls.get(1)!
    expect(control.openJobs).toBe(PROFILES.window.ceiling)
    for (let tick = 0; tick < 20; tick++) control = one(inputOf({ control, overloaded: 1 })).controls.get(1)!
    expect(control).toMatchObject({ openJobs: PROFILES.window.floor, floorSince: 1_000 })
    // a window budget moved into the background is clamped to its ceiling
    expect(decide('background', new Map([[1, inputOf({ control: { ...control, openJobs: 20_000 } }, { open: 0 })]]), 0, STALL, 1)
      .controls.get(1)!.openJobs).toBe(PROFILES.background.ceiling)
  })

  it('admits nothing while paused, and a quarter of the open jobs a slice', () => {
    expect(budgetOf('window', firstControl('window'), false)).toMatchObject({ openJobs: 1_000, slice: 250, duty: 0.9, governed: true })
    expect(budgetOf('window', firstControl('window'), true)).toMatchObject({ openJobs: 0, slice: 0 })
  })
})

describe('rollout progress', () => {
  it('moves the rate toward the latest pace and sets the finish from it', () => {
    const first = progressed(emptyProgress(), 0, 1_000, 10_000)
    const second = progressed(first, 100, 1_000, 20_000)
    expect(second.rate).toBe(10)
    expect(second.etaAt).toBe(20_000 + 90_000)
    const third = progressed(second, 100, 1_000, 30_000)
    expect(third.rate).toBeCloseTo(7)
  })

  it('estimates from the earlier runs and sizes the window', () => {
    expect(estimateOf(10_000, [])).toBeNull()
    expect(estimateOf(10_000, [10, 30])).toBe(500_000)
    expect(windowFor(null)).toBe(60 * 60_000)
    expect(windowFor(60_000)).toBe(15 * 60_000)
    expect(windowFor(40 * 60_000)).toBe(70 * 60_000)
  })
})
