index builds_card
CREATE INDEX builds_card ON builds (card)

index builds_player
CREATE INDEX builds_player ON builds (uid, snap_h)

index builds_state
CREATE INDEX builds_state ON builds (state)

index events_build
CREATE INDEX events_build ON events (build, at)

index j1_detail
CREATE INDEX j1_detail ON j1 (build) WHERE status <> 0 AND detail_at IS NULL

index j1_from
CREATE INDEX j1_from ON j1 (detail_from) WHERE detail_from IS NOT NULL

index j1_open
CREATE INDEX j1_open ON j1 (progress_at) WHERE status = 0

index j1_status
CREATE INDEX j1_status ON j1 (status)

index j1_unsent
CREATE INDEX j1_unsent ON j1 (build) WHERE status = 0 AND sent_at IS NULL

index n1_build
CREATE INDEX n1_build ON n1 (build)

index timings_at
CREATE INDEX timings_at ON timings (at)

index x1_q
CREATE INDEX x1_q ON x1 (kind, q)

table builds
CREATE TABLE builds (id INTEGER PRIMARY KEY, uid INTEGER NOT NULL, seq INTEGER NOT NULL,
    state INTEGER NOT NULL, owner_hidden_at INTEGER, card TEXT NOT NULL, snap_h TEXT NOT NULL, snap BLOB NOT NULL,
    card_stats BLOB, drawn_at INTEGER NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL,
    ended_at INTEGER, scored_at INTEGER, upload_sent INTEGER, verified INTEGER NOT NULL DEFAULT 1)

table c1
CREATE TABLE c1 (facet INTEGER NOT NULL, sr INTEGER NOT NULL, bucket INTEGER NOT NULL,
      n INTEGER NOT NULL, PRIMARY KEY (facet, sr, bucket)) WITHOUT ROWID

table cells
CREATE TABLE cells (rs INTEGER NOT NULL, cell INTEGER NOT NULL, key TEXT NOT NULL, team_id TEXT NOT NULL,
    team_key TEXT NOT NULL, team_rank INTEGER NOT NULL, weapon_id INTEGER NOT NULL, weapon_rank INTEGER NOT NULL,
    weapon_role TEXT NOT NULL, members TEXT NOT NULL, team_facet INTEGER NOT NULL, weapon_facet INTEGER NOT NULL,
    cell_facet INTEGER NOT NULL, reuse INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (rs, cell)) WITHOUT ROWID

table d1
CREATE TABLE d1 (build INTEGER NOT NULL, cell INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (build, cell)) WITHOUT ROWID

table e1
CREATE TABLE e1 (facet INTEGER NOT NULL, ns INTEGER NOT NULL, build INTEGER NOT NULL,
      sr INTEGER NOT NULL, cell INTEGER NOT NULL, er INTEGER, PRIMARY KEY (facet, ns, build)) WITHOUT ROWID

table events
CREATE TABLE events (build INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT, data TEXT)

table j1
CREATE TABLE j1 (build INTEGER PRIMARY KEY, gen INTEGER NOT NULL, expected INTEGER NOT NULL,
      done INTEGER NOT NULL, status INTEGER NOT NULL, best_cell INTEGER, best_q INTEGER, lane INTEGER NOT NULL,
      created_at INTEGER NOT NULL, progress_at INTEGER NOT NULL, sent_at INTEGER, finished_at INTEGER,
      resumes INTEGER NOT NULL DEFAULT 0, detail_at INTEGER, listed_sr INTEGER, detail_from INTEGER)

table k1
CREATE TABLE k1 (facet INTEGER NOT NULL, sr INTEGER NOT NULL, er INTEGER NOT NULL,
      n INTEGER NOT NULL, PRIMARY KEY (facet, sr, er)) WITHOUT ROWID

table meta
CREATE TABLE meta (k TEXT PRIMARY KEY, v) WITHOUT ROWID

table n1
CREATE TABLE n1 (cell INTEGER NOT NULL, pkey INTEGER NOT NULL, build INTEGER NOT NULL, at INTEGER NOT NULL,
      cs INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (cell, pkey, build)) WITHOUT ROWID

table outbox
CREATE TABLE outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL)

table players
CREATE TABLE players (uid INTEGER PRIMARY KEY, name TEXT, region INTEGER, flags INTEGER NOT NULL,
    ver INTEGER NOT NULL, sent INTEGER)

table reasons
CREATE TABLE reasons (code INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE)

table rulesets
CREATE TABLE rulesets (rs INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, state INTEGER NOT NULL,
    installed_at INTEGER NOT NULL, live_at INTEGER, ended_at INTEGER, cursor INTEGER NOT NULL DEFAULT 0, reuse_from INTEGER)

table s1
CREATE TABLE s1 (build INTEGER PRIMARY KEY, cells BLOB NOT NULL)

table sqlite_sequence
CREATE TABLE sqlite_sequence(name,seq)

table timings
CREATE TABLE timings (at INTEGER NOT NULL, rs INTEGER NOT NULL, cell INTEGER NOT NULL, lane TEXT NOT NULL,
    runner TEXT NOT NULL, status INTEGER NOT NULL, ms INTEGER NOT NULL, wall_ms INTEGER, stages TEXT, anchor TEXT)

table w1
CREATE TABLE w1 (build INTEGER NOT NULL, weapon INTEGER NOT NULL, stats BLOB NOT NULL,
      PRIMARY KEY (build, weapon)) WITHOUT ROWID

table x1
CREATE TABLE x1 (kind INTEGER NOT NULL, build INTEGER NOT NULL, cell INTEGER NOT NULL, q INTEGER,
      PRIMARY KEY (kind, build, cell)) WITHOUT ROWID