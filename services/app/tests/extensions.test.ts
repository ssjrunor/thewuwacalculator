/*
  Author: Runor Ewhro
  description: checks that the api worker fills every platform extension point (platform/features/extensions.ts) with
               the leaderboard's part, and that registering again adds nothing twice.
*/

import { describe, expect, it } from 'vitest'
import '../src/entries/apiWorker.ts'
import { registerLeaderboard } from '../src/leaderboard/features/register.ts'
import { featureAccountRows, featureReadyChecks, unfilledExtensions } from '../src/platform/features/extensions.ts'

// a database whose statements are only counted
const db = { prepare: () => ({ bind: () => ({}) }) } as unknown as D1Database

describe('extension points', () => {
  it('are all filled by the api worker', () => {
    expect(unfilledExtensions()).toEqual([])
  })

  it('register once however often the leaderboard registers', () => {
    const rows = featureAccountRows(db, 'account').length
    const checks = featureReadyChecks().length
    registerLeaderboard()
    expect(featureAccountRows(db, 'account').length).toBe(rows)
    expect(featureReadyChecks().length).toBe(checks)
  })
})
