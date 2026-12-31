/*
  Author: Runor Ewhro
  description: checks the server's layers. src/platform has the app's own modules (accounts, sign-in, status,
               integrations, moderation), and each feature runs on it from its own folder (src/leaderboard). the
               platform never imports a feature. inside each, a folder imports only from its own layer or lower ones:
               shared, then db, then the Durable Objects and the scorer, then http, auth and clients, then features. a
               feature may import the platform at its own layer or lower. the worker entries mount everything, and
               every module can import env.ts.
*/

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../src')

// the app's own half, and the features running on it
const PLATFORM = 'platform'
const FEATURES = new Set(['leaderboard'])

// a folder's layer inside its half; folders on one layer may import each other unless they are listed as isolated
const LAYERS: Record<string, number> = {
  shared: 0, db: 1, board: 2, submissions: 2, scorer: 2, http: 3, auth: 3, clients: 3, ai: 3, features: 4,
}
// folders on one layer that cannot import each other: each is its own runtime or object
const ISOLATED = new Set(['board', 'submissions', 'scorer'])

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : []
  })
}

// [half, folder]: half is the platform, a feature, 'entries' or 'env.ts'
function placeOf(path: string): [string, string] {
  const [half, folder] = relative(SRC, path).split('/')
  return half === PLATFORM || FEATURES.has(half) ? [half, folder] : [half, '']
}

describe('the dependency rule', () => {
  it('imports only from the same layer or below, and the platform never from a feature', () => {
    const broken: string[] = []
    for (const file of sources(SRC)) {
      const [fromHalf, from] = placeOf(file)
      if (fromHalf === 'env.ts' || fromHalf === 'entries') continue
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const target = resolve(dirname(file), match[1])
        const [toHalf, to] = placeOf(target)
        const line = `${relative(SRC, file)} -> ${relative(SRC, target)}`
        if (toHalf === 'env.ts') continue
        if (toHalf === 'entries') { broken.push(`${line} (an entry)`); continue }
        if (fromHalf === PLATFORM && toHalf !== PLATFORM) { broken.push(`${line} (the platform imports a feature)`); continue }
        if (fromHalf !== toHalf && toHalf !== PLATFORM) { broken.push(`${line} (a feature imports another)`); continue }
        if (fromHalf === toHalf && from === to) continue
        const fromLayer = LAYERS[from]
        const toLayer = LAYERS[to]
        if (fromLayer === undefined || toLayer === undefined) {
          broken.push(`${line} (no layer)`)
        } else if (toLayer > fromLayer || (fromHalf === toHalf && toLayer === fromLayer && (ISOLATED.has(from) || ISOLATED.has(to)))) {
          broken.push(line)
        }
      }
    }
    expect(broken).toEqual([])
  })
})
