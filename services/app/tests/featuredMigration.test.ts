/*
  Author: Runor Ewhro
  description: checks migration 0041: profiles' featured builds move to featured documents, the profiles keep every
               other field, and the rebuilt table keeps its rows, index and people_changes triggers.
*/

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = join(__dirname, '../migrations')
const MOVE = '0041_featured_documents.sql'

function databaseBefore(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql') && name < MOVE).sort()) {
    db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
  }
  return db
}

const changes = (db: DatabaseSync) => (db.prepare(`SELECT n FROM totals WHERE key = 'people_changes'`).get() as { n: number }).n

describe('migration 0041', () => {
  it('moves featured builds to their own documents', () => {
    const db = databaseBefore()
    const put = db.prepare('INSERT INTO documents (kind, owner_id, schema_ver, body, updated_at, reviewed_at, reviewed_by) VALUES (?, ?, 1, ?, ?, ?, ?)')
    put.run('profile', 'acc-1', JSON.stringify({ displayName: 'Ana', links: [], featured: ['a-1', 'b-2'], privacy: { followers: true } }), 100, 90, 'mod')
    put.run('profile', 'acc-2', JSON.stringify({ links: [], featured: [], privacy: { followers: false } }), 200, null, null)
    put.run('views', 'acc-1', JSON.stringify({ views: [] }), 300, null, null)
    const before = changes(db)
    db.exec(readFileSync(join(MIGRATIONS, MOVE), 'utf8'))

    const rows = db.prepare('SELECT kind, owner_id, schema_ver, body, updated_at, reviewed_at, reviewed_by FROM documents ORDER BY kind, owner_id').all()
      .map((row) => ({ ...row, body: JSON.parse(String(row.body)) }))
    expect(rows).toEqual([
      { kind: 'featured', owner_id: 'acc-1', schema_ver: 1, body: { builds: ['a-1', 'b-2'] }, updated_at: 100, reviewed_at: null, reviewed_by: null },
      { kind: 'profile', owner_id: 'acc-1', schema_ver: 1, body: { displayName: 'Ana', links: [], privacy: { followers: true } }, updated_at: 100, reviewed_at: 90, reviewed_by: 'mod' },
      { kind: 'profile', owner_id: 'acc-2', schema_ver: 1, body: { links: [], privacy: { followers: false } }, updated_at: 200, reviewed_at: null, reviewed_by: null },
      { kind: 'views', owner_id: 'acc-1', schema_ver: 1, body: { views: [] }, updated_at: 300, reviewed_at: null, reviewed_by: null },
    ])
    expect(changes(db)).toBe(before + 1)
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE tbl_name = 'documents' AND type IN ('index', 'trigger') ORDER BY name`).all()
      .map((row) => row.name)).toEqual(['documents_people_in', 'documents_people_move', 'documents_people_out', 'documents_review', 'sqlite_autoindex_documents_1'])
    // a featured write counts as a people change
    db.prepare(`UPDATE documents SET body = '{"builds":[]}' WHERE kind = 'featured'`).run()
    expect(changes(db)).toBe(before + 2)
  })
})
