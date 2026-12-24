/*
  Author: Runor Ewhro
  description: checks the service's fixed contracts against stored snapshots: the route table, the Durable Object rpc
               methods, the board and registry SQLite schemas, and the R2 keys.
*/

import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { appRouter, router } from '../src/entries/apiWorker.ts'
import type { Router } from '../src/platform/http/router.ts'
import { BoardDO } from '../src/leaderboard/board/BoardDO.ts'
import { CardRegistryDO } from '../src/leaderboard/submissions/CardRegistryDO.ts'
import { ScorePool } from '../src/leaderboard/scorer/pool.ts'
import { RolloutGovernor } from '../src/leaderboard/features/rulesets/governor/RolloutGovernor.ts'
import { nodeSql } from '../src/platform/shared/sql.ts'
import { RegistryStore } from '../src/leaderboard/submissions/registry.ts'
import { memoryBoard, rulesetDef } from './board/support.ts'
import {
  detailKey, seedTemplateKey, benchmarksKey, contentKey, rulesetKey, cardImageKey, buildReadKey,
} from '../src/leaderboard/shared/r2.ts'
import { mediaKey } from '../src/platform/db/media.ts'

const SNAPSHOTS = './fixtures/contract'

// the public methods of a Durable Object class with their declared parameter counts, read from the class's source,
// because typescript's `private` is absent at runtime
function rpcMethods(type: { prototype: object }, source: URL): string[] {
  const methods = type.prototype as Record<string, (...args: unknown[]) => unknown>
  const declared = readFileSync(source, 'utf8').split('\n')
    .map((line) => /^ {2}(?:async )?([a-zA-Z]\w*)\(/.exec(line)?.[1])
    .filter((name): name is string => !!name && name !== 'constructor')
  return [...new Set(declared)].map((name) => `${name}/${methods[name]?.length ?? 'missing'}`).sort()
}

function schemaOf(db: DatabaseSync): string {
  const rows = db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name`).all() as
    Array<{ type: string; name: string; sql: string }>
  return rows.map((row) => `${row.type} ${row.name}\n${row.sql}`).join('\n\n')
}

// every route path of a mount, with each `:param` tried against the literals of other routes, and the registered route
// it reaches
function routeLines(mounted: Router): string {
  const routes = (mounted as unknown as { routes: Array<{ method: string; segments: string[]; handler: unknown }> }).routes
  // name a handler by its registered route, so renaming or wrapping it does not change the snapshot
  const registered = new Map(routes.map((route) => [route.handler, `${route.method} /${route.segments.join('/')}`]))
  // try each param segment with every literal of other routes in that position, so a change of precedence between
  // overlapping routes shows as a different handler
  const literals = (index: number) => [...new Set(routes.map((route) => route.segments[index]).filter((s) => s && !s.startsWith(':')))]
  const lines = new Set<string>()
  for (const route of routes) {
    let paths: string[][] = [[]]
    route.segments.forEach((segment, index) => {
      const options = segment.startsWith(':') ? ['x', ...literals(index)] : [segment]
      paths = paths.flatMap((path) => options.map((option) => [...path, option]))
    })
    for (const path of paths) {
      const text = `/${path.join('/')}`
      let reached: string
      try {
        reached = registered.get(mounted.match(route.method, text).handler) ?? '(unregistered)'
      } catch (error) {
        reached = `(${(error as Error).message})`
      }
      lines.add(`${route.method} ${text} -> ${reached}`)
    }
  }
  return [...lines].sort().join('\n')
}

describe('the service contract', () => {
  it('matches the route table and each path\'s handler, at /api/lb and at /api', async () => {
    await expect(routeLines(router)).toMatchFileSnapshot(`${SNAPSHOTS}/routes.txt`)
    await expect(routeLines(appRouter)).toMatchFileSnapshot(`${SNAPSHOTS}/app-routes.txt`)
  })

  it('matches the durable object rpc methods', async () => {
    const methods = { BoardDO: rpcMethods(BoardDO, new URL('../src/leaderboard/board/BoardDO.ts', import.meta.url)), CardRegistryDO: rpcMethods(CardRegistryDO, new URL('../src/leaderboard/submissions/CardRegistryDO.ts', import.meta.url)),
      ScorePool: rpcMethods(ScorePool, new URL('../src/leaderboard/scorer/pool.ts', import.meta.url)),
      RolloutGovernor: rpcMethods(RolloutGovernor, new URL('../src/leaderboard/features/rulesets/governor/RolloutGovernor.ts', import.meta.url)) }
    await expect(JSON.stringify(methods, null, 2)).toMatchFileSnapshot(`${SNAPSHOTS}/rpc.json`)
  })

  it('matches the board schema', async () => {
    const { store, db } = memoryBoard()
    store.catalog.installRuleset(rulesetDef(1), 1, { live: true })
    await expect(schemaOf(db)).toMatchFileSnapshot(`${SNAPSHOTS}/board-schema.sql`)
  })

  it('matches the registry schema', async () => {
    const db = new DatabaseSync(':memory:')
    new RegistryStore(nodeSql(db), 3)
    await expect(schemaOf(db)).toMatchFileSnapshot(`${SNAPSHOTS}/registry-schema.sql`)
  })

  it('matches the R2 keys', async () => {
    const keys = [
      rulesetKey('rs-1', 'manifest.json'), benchmarksKey('rs-1', '1506/a-21050046.json'), contentKey('ab'.repeat(32)),
      detailKey('rs-1', 1506, '1506-k'), seedTemplateKey('rs-1', 1506), cardImageKey({ id: 'a-1k2', ext: 'jpeg' }),
      buildReadKey('a-1k2', '2026-12-02.14'), mediaKey('m1'),
    ]
    await expect(keys.join('\n')).toMatchFileSnapshot(`${SNAPSHOTS}/r2-keys.txt`)
  })
})
