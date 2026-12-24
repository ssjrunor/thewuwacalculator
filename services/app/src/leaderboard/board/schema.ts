/*
  Author: Runor Ewhro
  description: a board's SQLite schema: base tables for builds, players and rulesets, and a set of tables per ruleset
               named by its number, so retiring one renames its tables out of the way (retired_<table>), emptied and
               dropped later in slices (catalog.ts retireSlice).
*/

// per-ruleset tables:
// s<rs> a build's scores, one blob per build (scorePack.ts; detail is in R2)
// x<rs> scores for health reports: failed cells, scores above perfect
// w<rs> the scored seat's stats per scenario weapon
// j<rs> a build's job: progress, best cell, listing
// d<rs> detail staged until its R2 object is written
// n<rs> bulk cells waiting to be sent, grouped by scenario and program key
// e<rs> board entries: one per listed build per facet, in rank order
// c<rs> entry counts per (facet, seq+region, bucket), read for ranks and totals
// k<rs> entry counts per (facet, seq+region, Energy Regen band), read for totals under an Energy Regen range

import type { SqlLike } from '../../platform/shared/sql.ts'

// the base schema's version; a board below it is migrated when its object loads
export const SCHEMA_VERSION = 9

// the oldest schema a board can be migrated from
const OLDEST_SCHEMA = 8

// statements per version, applied to a board at the version before it. a migration changes only structure (tables,
// indexes, columns) and meta, because it runs while the board loads (tests/board/bounded.test.ts); row work is a
// backfill in the alarm (BoardDO BACKGROUND)
export const MIGRATIONS: Record<number, string[]> = {
  // 9: entries have an Energy Regen band (e<rs>.er, counted in k<rs>). queues an entries rebuild for every ruleset to
  // write the bands (store.rebuildEntries), restarting one in progress, whose tables lack the column
  9: [
    `INSERT INTO meta (k, v) VALUES ('entries_rebuild', NULL), ('entries_stale_rs', NULL) ON CONFLICT (k) DO UPDATE SET v = NULL`,
    `INSERT INTO meta (k, v) VALUES ('entries_stale', 0) ON CONFLICT (k) DO UPDATE SET v = 0`,
  ],
}

// per-version changes to the tables of every installed ruleset
export const RULESET_MIGRATIONS: Record<number, (sql: SqlLike, rs: number) => void> = {
  // 9: the band column (null until the rebuild writes it) and its counts; meta er_pending marks the ruleset until then
  // (store.erReady)
  9: (sql, rs) => {
    for (const table of [`e${rs}_new`, `c${rs}_new`, `e${rs}_stage`]) sql.run(`DROP TABLE IF EXISTS ${table}`)
    if (!sql.first(`SELECT 1 FROM pragma_table_info('e${rs}') WHERE name = 'er'`)) sql.run(`ALTER TABLE e${rs} ADD COLUMN er INTEGER`)
    sql.run(kTable(rs))
    sql.run(`INSERT INTO meta (k, v) VALUES ('er_pending', json_array(?)) ON CONFLICT (k) DO UPDATE SET v = json_insert(v, '$[#]', ?)`, rs, rs)
  },
}

// a ruleset's entry counts per Energy Regen band (store.erBand: ER_STEP percent steps, -1 for a build without stats)
const kTable = (rs: number) => `CREATE TABLE IF NOT EXISTS k${rs} (facet INTEGER NOT NULL, sr INTEGER NOT NULL, er INTEGER NOT NULL,
      n INTEGER NOT NULL, PRIMARY KEY (facet, sr, er)) WITHOUT ROWID`

const BASE = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID`,
  // state: 0 rolling, 1 live, 2 archived (tables dropped), 3 cancelled (dropped); reuse_from: the ruleset a rollout
  // may reuse scores from (checked per score in leaderboard/scorer/reuse.ts), or null
  `CREATE TABLE IF NOT EXISTS rulesets (rs INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, state INTEGER NOT NULL,
    installed_at INTEGER NOT NULL, live_at INTEGER, ended_at INTEGER, cursor INTEGER NOT NULL DEFAULT 0, reuse_from INTEGER)`,
  `CREATE TABLE IF NOT EXISTS cells (rs INTEGER NOT NULL, cell INTEGER NOT NULL, key TEXT NOT NULL, team_id TEXT NOT NULL,
    team_key TEXT NOT NULL, team_rank INTEGER NOT NULL, weapon_id INTEGER NOT NULL, weapon_rank INTEGER NOT NULL,
    weapon_role TEXT NOT NULL, members TEXT NOT NULL, team_facet INTEGER NOT NULL, weapon_facet INTEGER NOT NULL,
    cell_facet INTEGER NOT NULL, reuse INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (rs, cell)) WITHOUT ROWID`,
  // flags: 1 hide_uid, 2 masked (anonymous), 4 unlisted (banned); sent: hash of the standing last sent to D1
  // (player_boards), for skipping unchanged standings
  `CREATE TABLE IF NOT EXISTS players (uid INTEGER PRIMARY KEY, name TEXT, region INTEGER, flags INTEGER NOT NULL,
    ver INTEGER NOT NULL, sent INTEGER)`,
  // state: 0 active (stored and ranked as itself), 2 deleted, 3 hidden by staff; upload_sent: whether D1's
  // recent_uploads shows the upload (1) or not (0), null before the first send; verified: 1 when kuro served the
  // build's card, 0 for an image from elsewhere. boards created below schema 7 also have unread activated_by,
  // replaced_by and final_* columns, because dropping them rewrites the table
  `CREATE TABLE IF NOT EXISTS builds (id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, seq INTEGER NOT NULL,
    state INTEGER NOT NULL, owner_hidden_at INTEGER, card TEXT NOT NULL, snap_h TEXT NOT NULL, snap BLOB NOT NULL,
    card_stats BLOB, drawn_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
    ended_at INTEGER, scored_at INTEGER, upload_sent INTEGER, verified INTEGER NOT NULL DEFAULT 1)`,
  `CREATE INDEX IF NOT EXISTS builds_player ON builds (uid, snap_h)`,
  `CREATE INDEX IF NOT EXISTS builds_card ON builds (card)`,
  // counts stored builds without reading the table and its snapshots
  `CREATE INDEX IF NOT EXISTS builds_state ON builds (state)`,
  `CREATE TABLE IF NOT EXISTS events (build INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, data TEXT)`,
  `CREATE INDEX IF NOT EXISTS events_build ON events (build, at)`,
  // AUTOINCREMENT makes seqs unique after the outbox drains, because D1's board_sync guard treats a repeated seq as a
  // replay
  `CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reasons (code INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE)`,
  `CREATE TABLE IF NOT EXISTS timings (at INTEGER NOT NULL, rs INTEGER NOT NULL, cell INTEGER NOT NULL, lane TEXT NOT NULL,
    runner TEXT NOT NULL, status INTEGER NOT NULL, ms INTEGER NOT NULL, wall_ms INTEGER, stages TEXT, anchor TEXT)`,
  `CREATE INDEX IF NOT EXISTS timings_at ON timings (at)`,
]

// the tables of one ruleset
export function rulesetTables(rs: number): string[] {
  if (!Number.isInteger(rs) || rs <= 0) throw new Error(`schema: ruleset number ${rs}`)
  return [
    // a build's scores, every cell in one blob (scorePack.ts), read and written as one row
    `CREATE TABLE IF NOT EXISTS s${rs} (build INTEGER PRIMARY KEY, cells BLOB NOT NULL)`,
    // scores for health reports: kind 0 a cell that failed to score (status error), 1 a score past the perfect build
    // (leaderboard/shared/score.ts SCORE_FLAGS.overPerfect)
    `CREATE TABLE IF NOT EXISTS x${rs} (kind INTEGER NOT NULL, build INTEGER NOT NULL, cell INTEGER NOT NULL, q INTEGER,
      PRIMARY KEY (kind, build, cell)) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS x${rs}_q ON x${rs} (kind, q)`,
    `CREATE TABLE IF NOT EXISTS w${rs} (build INTEGER NOT NULL, weapon INTEGER NOT NULL, stats BLOB NOT NULL,
      PRIMARY KEY (build, weapon)) WITHOUT ROWID`,
    // status: 0 scoring, 1 scored, 2 failed; lane: 0 interactive, 1 bulk; listed_sr: the seq+region key of the build's
    // entries, or null without entries; detail_from: the ruleset (rs) whose detail object this job reads when a
    // rollout reused every cell, null for the job's own object
    `CREATE TABLE IF NOT EXISTS j${rs} (build INTEGER PRIMARY KEY, gen INTEGER NOT NULL, expected INTEGER NOT NULL,
      done INTEGER NOT NULL, status INTEGER NOT NULL, best_cell INTEGER, best_q INTEGER, lane INTEGER NOT NULL,
      created_at INTEGER NOT NULL, progress_at INTEGER NOT NULL, sent_at INTEGER, finished_at INTEGER,
      resumes INTEGER NOT NULL DEFAULT 0, detail_at INTEGER, listed_sr INTEGER, detail_from INTEGER)`,
    `CREATE TABLE IF NOT EXISTS d${rs} (build INTEGER NOT NULL, cell INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (build, cell)) WITHOUT ROWID`,
    // ns is -q, so key order is rank order: highest score first, then the earlier build; er: the Energy Regen band of the
    // row's stats (store.erBand), -1 without stats
    `CREATE TABLE IF NOT EXISTS e${rs} (facet INTEGER NOT NULL, ns INTEGER NOT NULL, build INTEGER NOT NULL,
      sr INTEGER NOT NULL, cell INTEGER NOT NULL, er INTEGER, PRIMARY KEY (facet, ns, build)) WITHOUT ROWID`,
    `CREATE TABLE IF NOT EXISTS c${rs} (facet INTEGER NOT NULL, sr INTEGER NOT NULL, bucket INTEGER NOT NULL,
      n INTEGER NOT NULL, PRIMARY KEY (facet, sr, bucket)) WITHOUT ROWID`,
    kTable(rs),
    // bulk cells staged for group messages (store.cutGroups): pkey hashes the build's program key
    // (domain/leaderboard/programKey.ts), grouping builds with one program into one message; at: staging time;
    // cs: the scorer also measures the build's own stats with this cell
    `CREATE TABLE IF NOT EXISTS n${rs} (cell INTEGER NOT NULL, pkey INTEGER NOT NULL, build INTEGER NOT NULL, at INTEGER NOT NULL,
      cs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (cell, pkey, build)) WITHOUT ROWID`,
    `CREATE INDEX IF NOT EXISTS n${rs}_build ON n${rs} (build)`,
    `CREATE INDEX IF NOT EXISTS j${rs}_open ON j${rs} (progress_at) WHERE status = 0`,
    `CREATE INDEX IF NOT EXISTS j${rs}_unsent ON j${rs} (build) WHERE status = 0 AND sent_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS j${rs}_detail ON j${rs} (build) WHERE status <> 0 AND detail_at IS NULL`,
    // the jobs that read an earlier ruleset's object, for that ruleset's purge when this one ends
    `CREATE INDEX IF NOT EXISTS j${rs}_from ON j${rs} (detail_from) WHERE detail_from IS NOT NULL`,
    // jobs per status, counted without reading the table
    `CREATE INDEX IF NOT EXISTS j${rs}_status ON j${rs} (status)`,
  ]
}

// every table a ruleset can have, its rebuild's tables included
export const rulesetTableNames = (rs: number): string[] =>
  [...['s', 'x', 'w', 'j', 'd', 'e', 'c', 'k', 'n'].map((prefix) => `${prefix}${rs}`), `e${rs}_new`, `c${rs}_new`, `k${rs}_new`, `e${rs}_stage`]

// the name of a retired ruleset's table until it is emptied and dropped
export const retiredName = (table: string) => `retired_${table}`

// creates or migrates the base schema
export function ensureSchema(sql: SqlLike): void {
  const row = (() => {
    try {
      return sql.first<{ v: number }>(`SELECT v FROM meta WHERE k = 'schema'`)
    } catch {
      return null
    }
  })()
  if (row && row.v >= SCHEMA_VERSION) return
  if (row && row.v < OLDEST_SCHEMA) throw new Error(`board: schema ${row.v} is older than the oldest migratable schema ${OLDEST_SCHEMA}`)
  sql.transaction(() => {
    // a board with the base tables runs each later version's changes; an empty one creates them all from BASE
    if (row) {
      // the rulesets whose tables are on this board; archiving or cancelling a ruleset drops its tables
      const held = sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'j[0-9]*'`)
        .map((table) => Number(table.name.slice(1))).filter((rs) => Number.isInteger(rs) && rs > 0)
      for (let version = row.v + 1; version <= SCHEMA_VERSION; version += 1) {
        for (const statement of MIGRATIONS[version] ?? []) sql.run(statement)
        for (const rs of held) RULESET_MIGRATIONS[version]?.(sql, rs)
      }
    }
    for (const statement of BASE) sql.run(statement)
    sql.run(`INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, SCHEMA_VERSION)
  })
}
