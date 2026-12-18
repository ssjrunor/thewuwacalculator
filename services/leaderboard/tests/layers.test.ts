/*
  Author: Runor Ewhro
  description: checks the service's layers: a source folder imports only from its own layer or lower ones. shared,
               then db, then the Durable Objects and the scorer, then http, auth and clients, then features, then the
               worker entries; every module can import env.ts.
*/

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = resolve(__dirname, '../src')

// a folder's layer; folders on one layer may import each other unless they are listed as isolated
const LAYERS: Record<string, number> = {
  shared: 0, db: 1, board: 2, cards: 2, scorer: 2, http: 3, auth: 3, clients: 3, features: 4, entries: 5,
}
// folders on one layer that cannot import each other: each is its own runtime or object
const ISOLATED = new Set(['board', 'cards', 'scorer'])

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : []
  })
}

const folderOf = (path: string) => relative(SRC, path).split('/')[0]

describe('the dependency rule', () => {
  it('imports only from the same layer or below', () => {
    const broken: string[] = []
    for (const file of sources(SRC)) {
      const from = folderOf(file)
      if (from === 'env.ts') continue
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const target = resolve(dirname(file), match[1])
        const to = folderOf(target)
        if (to === 'env.ts' || to === from) continue
        const fromLayer = LAYERS[from]
        const toLayer = LAYERS[to]
        if (fromLayer === undefined || toLayer === undefined) {
          broken.push(`${relative(SRC, file)} -> ${match[1]} (no layer)`)
        } else if (toLayer > fromLayer || (toLayer === fromLayer && (ISOLATED.has(from) || ISOLATED.has(to)))) {
          broken.push(`${relative(SRC, file)} -> ${relative(SRC, target)}`)
        }
      }
    }
    expect(broken).toEqual([])
  })
})
