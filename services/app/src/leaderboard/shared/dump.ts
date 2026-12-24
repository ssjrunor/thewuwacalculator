/*
  Author: Runor Ewhro
  description: copies a Durable Object's tables to R2 as the parts loadPart reads (leaderboard/shared/load.ts), one gzipped part per
               object, for recovery past the 30 days of point-in-time recovery.
*/

import { gzipJson, toBase64 } from '../../platform/shared/codec.ts'
import type { LoadPart, LoadValue } from './load.ts'

// rows per part, which bounds the memory of one part and the request that loads it
const PART_ROWS = 2_000
// tries at a copy with no write during it; the last try is stored and marked as moved
const TRIES = 3

interface DumpStorage {
  sql: { exec(query: string, ...binds: unknown[]): { toArray(): Array<Record<string, unknown>> } }
}

export interface DumpReport {
  parts: number
  rows: number
  // writes ran during the copy, so its tables can differ on the newest rows
  moved: boolean
}

// a part's key below its copy's prefix
export const partKey = (prefix: string, part: number): string => `${prefix}/${String(part).padStart(5, '0')}.json.gz`

const valueOf = (value: unknown): LoadValue => {
  if (value instanceof ArrayBuffer) return { b: toBase64(new Uint8Array(value)) }
  return value instanceof Uint8Array ? { b: toBase64(value) } : value as number | string | null
}

// the tables and indexes of the object, without the runtime's and sqlite's own
const ownSchema = (storage: DumpStorage) => storage.sql.exec(`SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE sql IS NOT NULL AND type IN ('table', 'index') AND tbl_name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
  ORDER BY type = 'index', rowid`).toArray() as Array<{ type: string; name: string; tbl_name: string; sql: string }>

// a table's rows in slices, each starting after the last one's key: the rowid, or the primary key of a table without one
function* slices(storage: DumpStorage, table: string, sql: string): Generator<{ columns: string[]; rows: LoadValue[][] }> {
  const info = storage.sql.exec(`PRAGMA table_info("${table}")`).toArray() as Array<{ name: string; pk: number }>
  const columns = info.map((column) => column.name)
  const keyed = /WITHOUT ROWID\s*$/i.test(sql)
  const key = keyed ? info.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => `"${column.name}"`) : ['rowid']
  const list = columns.map((column) => `"${column}"`).join(', ')
  const keys = key.map((column, index) => `${column} AS "__k${index}"`).join(', ')
  let after: unknown[] | null = null
  for (;;) {
    const where: string = after ? `WHERE (${key.join(', ')}) > (${key.map(() => '?').join(', ')})` : ''
    const rows: Array<Record<string, unknown>> = storage.sql.exec(`SELECT ${list}, ${keys} FROM "${table}" ${where} ORDER BY ${key.join(', ')} LIMIT ${PART_ROWS}`,
      ...after ?? []).toArray()
    if (rows.length) yield { columns, rows: rows.map((row) => columns.map((column) => valueOf(row[column]))) }
    if (rows.length < PART_ROWS) return
    const last = rows[rows.length - 1]
    after = key.map((_, index) => last[`__k${index}`])
  }
}

function* partsOf(storage: DumpStorage): Generator<LoadPart> {
  const schema = ownSchema(storage)
  yield { step: 'begin', schema: schema.map((entry) => entry.sql) }
  for (const entry of schema) {
    if (entry.type !== 'table') continue
    for (const { columns, rows } of slices(storage, entry.name, entry.sql)) yield { step: 'rows', table: entry.name, columns, rows }
  }
  // the counters of AUTOINCREMENT tables, which continue past deleted rows
  const counted = storage.sql.exec(`SELECT name FROM sqlite_master WHERE name = 'sqlite_sequence'`).toArray().length > 0
  if (counted) {
    const rows = storage.sql.exec('SELECT name, seq FROM sqlite_sequence').toArray().map((row): [string, number] => [String(row.name), Number(row.seq)])
    if (rows.length) yield { step: 'sequence', rows }
  }
  yield { step: 'end' }
}

// copies the object below `prefix`
export async function dumpObject(storage: DumpStorage, bucket: R2Bucket, prefix: string): Promise<DumpReport> {
  // rows written since the object started; the copy itself writes none
  const written = () => Number(storage.sql.exec('SELECT total_changes() AS n').toArray()[0].n)
  for (let attempt = 1; ; attempt += 1) {
    const before = written()
    let parts = 0
    let rows = 0
    for (const part of partsOf(storage)) {
      await bucket.put(partKey(prefix, parts), await gzipJson(part), { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } })
      parts += 1
      if (part.step === 'rows') rows += part.rows.length
    }
    const moved = before !== written()
    if (!moved || attempt === TRIES) return { parts, rows, moved }
  }
}
