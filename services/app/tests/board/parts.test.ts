/*
  Author: Runor Ewhro
  description: checks which board parts call which (leaderboard/board/store.ts fields). parts call each other through
               the store, so this test is the only check on new calls between parts; a new call is added to ALLOWED in
               the same change.
*/

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const BOARD = resolve(__dirname, '../../src/leaderboard/board')

// the store field of each part, by its file
const PARTS: Record<string, string> = {
  catalog: 'catalog', builds: 'builds', jobs: 'jobs', groups: 'groups', scoring: 'scoring', details: 'details',
  entries: 'entries', rebuild: 'rebuild', walks: 'walker', standings: 'standings', seeds: 'seeds',
}

// the parts each part may call; jobs and scoring, entries and rebuild, and rebuild and the walker call each other
const ALLOWED: Record<string, string[]> = {
  catalog: ['details', 'entries', 'rebuild'],
  builds: ['entries', 'jobs'],
  jobs: ['details', 'entries', 'groups', 'scoring'],
  groups: [],
  scoring: ['entries', 'groups', 'jobs'],
  details: [],
  entries: ['rebuild'],
  rebuild: ['entries', 'walker'],
  walker: ['jobs', 'rebuild', 'scoring'],
  standings: [],
  seeds: ['rebuild', 'standings', 'walker'],
}

function calls(): Record<string, string[]> {
  const fields = new Set(Object.values(PARTS))
  return Object.fromEntries(Object.entries(PARTS).map(([file, field]) => {
    const text = readFileSync(resolve(BOARD, `${file}.ts`), 'utf8')
    const called = new Set([...text.matchAll(/this\.board\.(\w+)\b/g)].map((match) => match[1]).filter((name) => fields.has(name) && name !== field))
    return [field, [...called].sort()]
  }))
}

describe('board parts', () => {
  it('call only the parts listed in ALLOWED', () => {
    // calls() lists every call between parts; a call missing from ALLOWED fails here
    expect(calls()).toEqual(ALLOWED)
  })

  it('cover every part on the store', () => {
    const store = readFileSync(resolve(BOARD, 'store.ts'), 'utf8')
    const fields = [...store.matchAll(/^\s+readonly (\w+) = new \w+\(this\)/gm)].map((match) => match[1]).sort()
    expect(fields).toEqual(Object.values(PARTS).sort())
  })
})
