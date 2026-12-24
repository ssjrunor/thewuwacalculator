/*
  Author: Runor Ewhro
  description: checks the leaderboard module's layers: a folder imports only from itself or lower layers. core and
               media, then hover, viewer, menus, people, build, the pages, the app chrome, and the page shell.
*/

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = __dirname

const LAYERS: Record<string, number> = {
  core: 0, media: 0, hover: 1, viewer: 2, menus: 3, people: 4, build: 5,
  board: 6, boards: 6, activity: 6, profiles: 6, profile: 6, staff: 6, previews: 6,
  chrome: 7, page: 8, entry: 9,
}
// folders on one layer that cannot import each other: each is its own page, or its own kind of code
const ISOLATED = new Set(['core', 'media', 'board', 'boards', 'activity', 'profiles', 'profile', 'staff', 'previews'])

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path)
    return /\.tsx?$/.test(name) && !name.endsWith('.test.ts') ? [path] : []
  })
}

const folderOf = (path: string) => relative(ROOT, path).split('/')[0]

describe('the leaderboard dependency rule', () => {
  it('imports only from the same layer or below', () => {
    const broken: string[] = []
    for (const file of sources(ROOT)) {
      const from = folderOf(file)
      for (const match of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
        const target = resolve(dirname(file), match[1])
        const to = folderOf(target)
        if (to === from) continue
        const fromLayer = LAYERS[from], toLayer = LAYERS[to]
        if (fromLayer === undefined || toLayer === undefined) broken.push(`${relative(ROOT, file)} -> ${match[1]} (no layer)`)
        else if (toLayer > fromLayer || (toLayer === fromLayer && (ISOLATED.has(from) || ISOLATED.has(to)))) {
          broken.push(`${relative(ROOT, file)} -> ${relative(ROOT, target)}`)
        }
      }
    }
    expect(broken).toEqual([])
  })

  it('is imported from outside only through its entry points', () => {
    const ENTRIES = new Set(['entry/page', 'entry/head', 'entry/submitBar', 'entry/submit', 'entry/prefetch'])
    const outside = resolve(ROOT, '../..')
    const broken: string[] = []
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (path === ROOT || name === 'node_modules') return []
      return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : []
    })
    for (const file of walk(outside)) {
      for (const match of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'([^']*modules\/leaderboard\/[^']+)'/g)) {
        const entry = match[1].split('modules/leaderboard/')[1]
        if (!ENTRIES.has(entry)) broken.push(`${relative(outside, file)} -> ${entry}`)
      }
    }
    expect(broken).toEqual([])
  })
})
