/*
  Author: Runor Ewhro
  description: loading a copy of a board through the transfer routes, as scripts/leaderboard/tools/transfer.mjs sends
               it: closed without TRANSFER_OPEN, refused over a board that has builds and under another board's name,
               and read back as the board it copied.
*/

import { afterEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import type { LoadPart } from '../src/board/load.ts'
import { A, B, boardDb, call, env, seedPlayer, setUpAccountHarness, settle } from './accountHarness'

setUpAccountHarness()

// a board's tables as the tool's load parts
function partsOf(db: DatabaseSync): LoadPart[] {
  const own = (name: string) => !name.startsWith('sqlite_') && !name.startsWith('_cf_')
  const schema = (db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND type IN ('table', 'index')
    ORDER BY type = 'index', rowid`).all() as Array<{ name: string; tbl_name: string; sql: string }>)
    .filter((row) => own(row.name) && own(row.tbl_name)).map((row) => row.sql)
  const parts: LoadPart[] = [{ step: 'begin', schema }]
  for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>) {
    if (!own(name)) continue
    const columns = (db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as Array<{ name: string }>).map((row) => row.name)
    const rows = (db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>).map((row) => columns.map((column) => {
      const value = row[column]
      return value instanceof Uint8Array ? { b: Buffer.from(value).toString('base64') } : value as number | string | null
    }))
    if (rows.length) parts.push({ step: 'rows', table: name, columns, rows })
  }
  parts.push({ step: 'end' })
  return parts
}

const load = (name: string, part: LoadPart, admin = true) => call('POST', `/admin/transfer/boards/${name}`, { admin, body: part })

async function loadAll(name: string, parts: LoadPart[]) {
  for (const part of parts) {
    const response = await load(name, part)
    if (response.status !== 200) return response
  }
  return { status: 200, body: null }
}

describe('transfer', () => {
  afterEach(() => { delete (env as { TRANSFER_OPEN?: string }).TRANSFER_OPEN })

  it('loads a copy of a board that reads as the board it copied', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await seedPlayer(B, 'Beta', 110)
    await settle()
    const reads = async () => Promise.all([`/boards/1108`, `/players/${A}`].map(async (path) => (await call('GET', path)).body))
    const before = await reads()
    const parts = partsOf(boardDb())

    expect((await load('1108', parts[0])).status).toBe(404)
    ;(env as { TRANSFER_OPEN?: string }).TRANSFER_OPEN = '1'
    expect((await load('1108', parts[0], false)).status).toBeGreaterThanOrEqual(401)
    expect((await call('GET', '/admin/transfer', { admin: true })).body.linkKey).toBe('1164a0b87966')
    expect((await load('1108', parts[0])).body.error.message).toMatch(/already holds builds/)

    // a new deployment's board starts empty
    env.BOARDS.instances.delete('1108')
    expect(await loadAll('1108', parts)).toMatchObject({ status: 200 })
    await settle()
    expect(await reads()).toEqual(before)
  })

  it('refuses a copy loaded under another board\'s name', async () => {
    await seedPlayer(A, 'Alpha', 120)
    await settle()
    ;(env as { TRANSFER_OPEN?: string }).TRANSFER_OPEN = '1'
    const response = await loadAll('1205', partsOf(boardDb()))
    expect(response.body.error.message).toMatch(/resonator 1108, not 1205/)
  })

  it('stores an object in the bucket named', async () => {
    ;(env as { TRANSFER_OPEN?: string }).TRANSFER_OPEN = '1'
    const put = await call('PUT', '/admin/transfer/objects/cards?key=cards%2F1-a.png', { admin: true, raw: new Uint8Array([1, 2, 3]),
      headers: { 'content-type': 'image/png', 'x-lb-meta': JSON.stringify({ by: 'copy' }) } })
    expect(put.status).toBe(200)
    const object = await env.CARDS.get('cards/1-a.png')
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect((await call('PUT', '/admin/transfer/objects/other?key=x', { admin: true, raw: new Uint8Array([1]) })).status).toBe(400)
  })
})
