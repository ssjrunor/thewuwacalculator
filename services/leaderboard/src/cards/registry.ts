/*
  Author: Runor Ewhro
  description: one card registry shard: the cards whose link hash starts with its hex digit, their outcomes and their
               reads. images and each read's evidence (snapshot and confidence) are objects in CARDS.
*/

// a card is deduped by link hash; an uploaded image's hash is of its bytes (shared/hash.ts uploadHash)
// objects: cards/<card id>.<ext> and reads/<card id>/<parser ver>.json

import { formatCardId } from '../shared/ids.ts'
import type { SqlLike } from '../shared/sql.ts'
import { cardReadKey } from '../shared/r2.ts'

// the source of the card's image: served by kuro, or uploaded
export type CardSource = 'kuro' | 'upload'

export type CardStatusCode = 'pending' | 'read' | 'rejected' | 'blocked'

export interface CardRecord {
  // the card's public id
  id: string
  no: number
  link_hash: string
  ext: 'jpg' | 'png'
  content_type: 'image/jpeg' | 'image/png'
  byte_size: number
  image_sha256: string
  source: CardSource
  // when kuro drew the card, or when an uploaded image was received
  kuro_last_modified: number
  fetched_at: number
  status: CardStatusCode
  reject_reason: string | null
  image_erased_at: number | null
  // its accepted read's result, null before one
  uid: number | null
  resonator: number | null
  // the build created from it, once placed
  build: string | null
  read_ver: string | null
}

export interface NewCard {
  linkHash: string
  contentType: 'image/jpeg' | 'image/png'
  byteSize: number
  imageSha256: string
  source: CardSource
  lastModified: number
}

// a card refused at its read, as the health report lists it
export interface RefusedCard {
  id: string
  reason: string
  // when it was last refused
  at: number
  // the uid read by its newest read, if any
  uid: number | null
  // the R2 key of its newest read's evidence; null when no read finished (read_failed)
  evidence: string | null
  // whether its image is stored (retention erases it)
  imageKept: boolean
}

export interface ReadSummary {
  parserVer: string
  outcome: 'ok' | 'uid_unreadable' | 'unreadable' | 'unsupported'
  uid: number | null
  resonator: number | null
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS cards (no INTEGER PRIMARY KEY, link_hash TEXT NOT NULL UNIQUE, ext TEXT NOT NULL,
    content_type TEXT NOT NULL, byte_size INTEGER NOT NULL, image_sha256 TEXT NOT NULL, kuro_last_modified INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL, status TEXT NOT NULL, reject_reason TEXT, image_erased_at INTEGER, uid INTEGER, resonator INTEGER,
    build TEXT, read_ver TEXT, source TEXT NOT NULL DEFAULT 'kuro')`,
  `CREATE INDEX IF NOT EXISTS cards_uid ON cards (uid) WHERE uid IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS cards_status ON cards (status, fetched_at)`,
  `CREATE TABLE IF NOT EXISTS reads (card INTEGER NOT NULL, parser_ver TEXT NOT NULL, outcome TEXT NOT NULL, uid INTEGER,
    resonator INTEGER, at INTEGER NOT NULL, PRIMARY KEY (card, parser_ver)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS events (card INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, data TEXT)`,
  `CREATE INDEX IF NOT EXISTS events_card ON events (card, at)`,
]

type Row = Omit<CardRecord, 'id'>

const SCHEMA_VERSION = 4
// the oldest schema a stored shard can be migrated from
const OLDEST_SCHEMA = 4
// a stored shard's steps to each version; a new shard is created at the latest
const MIGRATIONS: Record<number, string> = {}

// the date of the player name on a card; an uploaded image has no drawn date, so any kuro card's name replaces its
// name
export const cardNameAt = (card: Pick<CardRecord, 'source' | 'kuro_last_modified'>) => card.source === 'kuro' ? card.kuro_last_modified : 0

export class RegistryStore {
  readonly sql: SqlLike
  readonly shard: number

  constructor(sql: SqlLike, shard: number) {
    this.sql = sql
    this.shard = shard
    sql.transaction(() => {
      for (const statement of SCHEMA) sql.run(statement)
      const stored = sql.first<{ v: number }>(`SELECT v FROM meta WHERE k = 'shard'`)
      if (!stored) sql.run(`INSERT INTO meta (k, v) VALUES ('shard', ?)`, shard)
      else if (stored.v !== shard) throw new Error(`registry: this storage is shard ${stored.v}'s, not ${shard}'s`)
      const from = stored ? sql.first<{ v: number }>(`SELECT v FROM meta WHERE k = 'schema'`)?.v ?? 1 : SCHEMA_VERSION
      if (from < OLDEST_SCHEMA) throw new Error(`registry: schema ${from} is older than the oldest migratable schema ${OLDEST_SCHEMA}`)
      for (let version = from + 1; version <= SCHEMA_VERSION; version += 1) sql.run(MIGRATIONS[version])
      if (!stored || from < SCHEMA_VERSION) sql.run(`INSERT OR REPLACE INTO meta (k, v) VALUES ('schema', ?)`, SCHEMA_VERSION)
    })
  }

  private withId(row: Row | null): CardRecord | null {
    return row ? { ...row, id: formatCardId({ shard: this.shard, no: row.no }) } : null
  }

  private event(no: number, kind: string, actor: string | null, data: unknown, now: number): void {
    this.sql.run(`INSERT INTO events (card, at, kind, actor, data) VALUES (?, ?, ?, ?, ?)`, no, now, kind, actor,
      data == null ? null : JSON.stringify(data))
  }

  get(no: number): CardRecord | null {
    return this.withId(this.sql.first<Row>(`SELECT * FROM cards WHERE no = ?`, no))
  }

  byLink(linkHash: string): CardRecord | null {
    return this.withId(this.sql.first<Row>(`SELECT * FROM cards WHERE link_hash = ?`, linkHash))
  }

  // records a new card pending its read; a known link returns its existing card
  record(card: NewCard, now: number): { card: CardRecord; inserted: boolean } {
    return this.sql.transaction(() => {
      const known = this.byLink(card.linkHash)
      if (known) return { card: known, inserted: false }
      this.sql.run(`INSERT INTO cards (link_hash, ext, content_type, byte_size, image_sha256, source, kuro_last_modified, fetched_at,
        status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`, card.linkHash, card.contentType === 'image/png' ? 'png' : 'jpg', card.contentType,
      card.byteSize, card.imageSha256, card.source, card.lastModified, now)
      const stored = this.byLink(card.linkHash)!
      this.event(stored.no, card.source === 'kuro' ? 'card.fetch' : 'card.upload', null, null, now)
      return { card: stored, inserted: true }
    })
  }

  setStatus(no: number, status: CardStatusCode, reason: string | null, now: number, actor: string | null = null): void {
    this.sql.transaction(() => {
      // a block is final: only block() sets the state, and later changes are ignored
      this.sql.run(`UPDATE cards SET status = ?, reject_reason = ? WHERE no = ? AND (status <> 'blocked' OR ? = 'blocked')`,
        status, reason, no, status)
      this.event(no, status === 'rejected' ? 'card.reject' : `card.${status}`, actor, reason == null ? null : { reason }, now)
    })
  }

  // store an erased card's image again and return the card to pending for a fresh read
  restoreImage(no: number, now: number): void {
    this.sql.transaction(() => {
      this.sql.run(`UPDATE cards SET status = 'pending', reject_reason = NULL, image_erased_at = NULL WHERE no = ? AND status <> 'blocked'`, no)
      this.event(no, 'card.refetch', null, null, now)
    })
  }

  markErased(nos: number[], now: number): void {
    if (!nos.length) return
    this.sql.transaction(() => {
      for (const no of nos) this.sql.run(`UPDATE cards SET image_erased_at = ? WHERE no = ?`, now, no)
    })
  }

  // record a read once per parser version (evidence is in R2); an accepted read marks the card read
  recordRead(no: number, read: ReadSummary, now: number): void {
    this.sql.transaction(() => {
      this.sql.run(`INSERT INTO reads (card, parser_ver, outcome, uid, resonator, at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (card, parser_ver) DO NOTHING`, no, read.parserVer, read.outcome, read.uid, read.resonator, now)
      this.sql.run(`UPDATE cards SET read_ver = ? WHERE no = ?`, read.parserVer, no)
    })
  }

  // place the card as this player's build: its status is `read` and it names the build
  setPlaced(no: number, uid: number, resonator: number, build: string, now: number): void {
    this.sql.transaction(() => {
      this.sql.run(`UPDATE cards SET status = 'read', reject_reason = NULL, uid = ?, resonator = ?, build = ? WHERE no = ? AND status <> 'blocked'`,
        uid, resonator, build, no)
      this.event(no, 'card.placed', null, { build }, now)
    })
  }

  block(no: number, actor: string, now: number): CardRecord | null {
    this.setStatus(no, 'blocked', 'blocked', now, actor)
    return this.get(no)
  }

  // the uid from a card's newest read, for a card refused before it was placed
  readUid(no: number): number | null {
    return this.sql.first<{ uid: number | null }>(`SELECT uid FROM reads WHERE card = ? AND uid IS NOT NULL ORDER BY at DESC LIMIT 1`, no)?.uid ?? null
  }


  // cards refused for one of `reasons` with images stored before `before`, for retention to erase
  refusedImages(before: number, limit: number, reasons: readonly string[]): CardRecord[] {
    return this.sql.all<Row>(`SELECT * FROM cards WHERE status = 'rejected' AND fetched_at < ? AND image_erased_at IS NULL
      AND reject_reason IN (SELECT value FROM json_each(?)) LIMIT ?`, before, JSON.stringify(reasons), limit).map((row) => this.withId(row)!)
  }

  // cards refused for one of `reasons` at or after `since`: a count per reason, and the newest `limit`. the query walks
  // the status index, because refused cards are few
  refusals(since: number, reasons: readonly string[], limit: number): { counts: Record<string, number>; recent: RefusedCard[] } {
    const rows = this.sql.all<Row & { refused_at: number }>(`SELECT * FROM (SELECT c.*,
        (SELECT MAX(e.at) FROM events e WHERE e.card = c.no AND e.kind = 'card.reject') AS refused_at
      FROM cards c WHERE c.status = 'rejected' AND c.reject_reason IN (SELECT value FROM json_each(?)))
      WHERE refused_at >= ? ORDER BY refused_at DESC`, JSON.stringify(reasons), since)
    const counts: Record<string, number> = {}
    for (const row of rows) counts[row.reject_reason!] = (counts[row.reject_reason!] ?? 0) + 1
    const recent = rows.slice(0, limit).map((row): RefusedCard => {
      const card = this.withId(row)!
      return { id: card.id, reason: row.reject_reason!, at: row.refused_at, uid: this.readUid(row.no),
        evidence: row.read_ver ? cardReadKey(card.id, row.read_ver) : null, imageKept: row.image_erased_at == null }
    })
    return { counts, recent }
  }

  // cards pending a read since `before`, whose read message was lost
  stuckPending(before: number, limit: number): CardRecord[] {
    return this.sql.all<Row>(`SELECT * FROM cards WHERE status = 'pending' AND fetched_at < ? LIMIT ?`, before, limit)
      .map((row) => this.withId(row)!)
  }

  events(no: number): Array<{ at: number; kind: string; actor: string | null; data: string | null }> {
    return this.sql.all(`SELECT at, kind, actor, data FROM events WHERE card = ? ORDER BY at`, no)
  }

  reads(no: number): Array<{ parser_ver: string; outcome: string; uid: number | null; resonator: number | null; at: number }> {
    return this.sql.all(`SELECT parser_ver, outcome, uid, resonator, at FROM reads WHERE card = ? ORDER BY at`, no)
  }
}
