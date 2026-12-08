/*
  Author: Runor Ewhro
  description: loads a Durable Object's tables from a copy made on another
               deployment (scripts/leaderboard/tools/transfer.mjs), a part at a
               time: `begin` replaces every table with the copy's schema,
               `rows` inserts rows, `sequence` sets AUTOINCREMENT counters and
               `end` checks the copy names this object. boards and registry
               shards load this way (api/moderation/transfer.ts).
*/

// a column value; a blob is sent as base64
export type LoadValue = number | string | null | { b: string }

export type LoadPart =
  // `replace` allows replacing an object that already has rows in its `holds` table
  | { step: 'begin'; schema: string[]; replace?: boolean }
  | { step: 'rows'; table: string; columns: string[]; rows: LoadValue[][] }
  | { step: 'sequence'; rows: Array<[string, number]> }
  | { step: 'end' }

interface LoadStorage {
  sql: { exec(query: string, ...binds: unknown[]): { toArray(): Array<Record<string, unknown>> } }
  transactionSync<T>(work: () => T): T
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const SCHEMA = /^CREATE (TABLE|INDEX|UNIQUE INDEX) /i

const quoted = (name: string) => {
  if (!NAME.test(name)) throw new Error(`load: ${name} is not a table or column name`)
  return `"${name}"`
}

const valueOf = (value: LoadValue): unknown => {
  if (value == null || typeof value !== 'object') return value
  const bytes = Uint8Array.from(atob(value.b), (char) => char.charCodeAt(0))
  return bytes.buffer
}

// the object's own tables: the runtime's (_cf_*) and sqlite's are left alone
const ownTables = (storage: LoadStorage) => storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'
  AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`).toArray().map((row) => String(row.name))

// applies one part; `holds` is the table whose rows mark an object in use, and `meta` the copy's own name in the
// meta table. returns the rows written
export function loadPart(storage: LoadStorage, part: LoadPart, holds: string, meta: { key: string; value: number }): number {
  return storage.transactionSync(() => {
    switch (part.step) {
      case 'begin': {
        if (!part.schema.every((statement) => SCHEMA.test(statement))) throw new Error('load: the schema holds a statement other than CREATE')
        const tables = ownTables(storage)
        if (!part.replace && tables.includes(holds)
          && Number(storage.sql.exec(`SELECT COUNT(*) AS n FROM ${quoted(holds)}`).toArray()[0].n) > 0) {
          throw new Error(`load: this object already holds ${holds}; send replace to overwrite it`)
        }
        for (const table of tables) storage.sql.exec(`DROP TABLE ${quoted(table)}`)
        for (const statement of part.schema) storage.sql.exec(statement)
        return 0
      }
      case 'rows': {
        const text = `INSERT INTO ${quoted(part.table)} (${part.columns.map(quoted).join(', ')})
          VALUES (${part.columns.map(() => '?').join(', ')})`
        for (const row of part.rows) storage.sql.exec(text, ...row.map(valueOf))
        return part.rows.length
      }
      case 'sequence': {
        for (const [table, seq] of part.rows) {
          storage.sql.exec(`UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?`, seq, table)
          storage.sql.exec(`INSERT INTO sqlite_sequence (name, seq) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ?)`,
            table, seq, table)
        }
        return part.rows.length
      }
      case 'end': {
        const row = storage.sql.exec(`SELECT v FROM meta WHERE k = ?`, meta.key).toArray()[0]
        if (Number(row?.v) !== meta.value) throw new Error(`load: the copy is ${meta.key} ${String(row?.v)}, not ${meta.value}`)
        return 0
      }
    }
  })
}
