-- Author: Runor Ewhro
-- description: the leaderboard's global database: identity, accounts, social, moderation, documents, the ruleset
--              catalog, and the projections each board writes through its outbox (src/leaderboard/db/projections.ts).
--              text ids (uuidv7) name rows created here, '<resonator>-<local base36>' a build, '<shard hex>-<no
--              base36>' a card and nine digits a uid; times are integer epoch milliseconds, enums are text with
--              CHECK, and json is text

-- identity

CREATE TABLE players (
  uid            TEXT PRIMARY KEY,
  region         TEXT,                                   -- the uid's first digit (the server)
  last_name      TEXT,                                   -- player name from the latest card
  hide_uid       INTEGER NOT NULL DEFAULT 0 CHECK (hide_uid IN (0, 1)),
  -- the player's choice: shown as Anonymous with their region
  anonymous      INTEGER NOT NULL DEFAULT 0 CHECK (anonymous IN (0, 1)),
  first_seen_at  INTEGER NOT NULL,
  last_seen_at   INTEGER NOT NULL,
  seed_batch     TEXT REFERENCES seed_batches (id),
  -- incremented with every change the boards read (hide_uid, anonymous, a ban); boards store the newest copy they
  -- receive (BoardDO.syncPlayer)
  ver            INTEGER NOT NULL DEFAULT 1,
  -- the first-drawn date of the card last_name was read from; a name is replaced by one from a card drawn at or after
  -- this date, and an undated name by any
  name_at        INTEGER,
  -- all stored builds, and boards with a build the profile shows (player_boards.active, ranked or not), updated by the
  -- player_boards triggers below for the profiles index (GET /profiles)
  builds         INTEGER NOT NULL DEFAULT 0,
  listed_boards  INTEGER NOT NULL DEFAULT 0,
  -- incremented with every write to the player's player_boards rows: the version of their cached profile
  -- (src/leaderboard/features/boards/versions.ts profileVersion)
  boards_changes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX players_region ON players (region);
CREATE INDEX players_seed_batch ON players (seed_batch) WHERE seed_batch IS NOT NULL;
-- the profiles index: one index per order over the listed set, with the same condition as
-- src/leaderboard/features/people/profiles.ts LISTED, which the planner matches word for word; the uid breaks ties
-- between pages
CREATE INDEX players_profiles_upload ON players (last_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_age ON players (first_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_builds ON players (builds, last_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_name ON players (last_name COLLATE NOCASE, uid)
  WHERE anonymous = 0 AND listed_boards > 0;

CREATE TABLE claims (
  id             TEXT PRIMARY KEY,
  uid            TEXT NOT NULL REFERENCES players (uid),
  card_id        TEXT NOT NULL,                          -- the registry card that proved the claim
  kind           TEXT NOT NULL CHECK (kind IN ('fresh_card')),
  created_at     INTEGER NOT NULL
);
CREATE INDEX claims_uid ON claims (uid, created_at);

-- a claim session (no account) acts for its claimed uids, an account session for the account's linked uids
CREATE TABLE sessions (
  token_hash     TEXT PRIMARY KEY,                       -- the session-keyed hmac of the cookie token
  account_id     TEXT,                                   -- the signed-in account; null for a claim session
  claim_id       TEXT REFERENCES claims (id),            -- the fresh card a claim session started with
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  revoked_at     INTEGER
);
CREATE INDEX sessions_expiry ON sessions (expires_at);
CREATE INDEX sessions_account ON sessions (account_id);

-- fresh-card proofs of claim sessions; account sessions have no rows
CREATE TABLE uid_holds (
  uid            TEXT PRIMARY KEY REFERENCES players (uid),
  token_hash     TEXT NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
  claim_id       TEXT NOT NULL REFERENCES claims (id),
  created_at     INTEGER NOT NULL
);
CREATE INDEX uid_holds_session ON uid_holds (token_hash);

-- a curator acting as an account or a uid (auth/acting.ts): a sessions row for the target, valid only with the
-- curator's own live session in the same browser
CREATE TABLE acting_sessions (
  token_hash     TEXT PRIMARY KEY REFERENCES sessions (token_hash) ON DELETE CASCADE,
  acted_by       TEXT NOT NULL,                          -- the account of the acting curator
  staff_token    TEXT NOT NULL,                          -- the curator's own session, by token hash
  uid            TEXT                                    -- the uid acted for when it has no account; null for an account
) WITHOUT ROWID;

CREATE TABLE accounts (
  id             TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  last_seen_at   INTEGER NOT NULL,
  feed_seen_at   INTEGER,
  seed_batch     TEXT REFERENCES seed_batches (id)
);
CREATE INDEX accounts_seed_batch ON accounts (seed_batch) WHERE seed_batch IS NOT NULL;

-- an account has at most one login per provider
CREATE TABLE account_slugs (
  slug           TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  until          INTEGER
) WITHOUT ROWID;
CREATE UNIQUE INDEX account_slugs_current ON account_slugs (account_id) WHERE until IS NULL;
CREATE INDEX account_slugs_account ON account_slugs (account_id);

-- an account's roles, one row per role; an account without rows is a plain user. src/domain/app/permissions.ts
-- defines each role's grants, rank and look and checks the names. `granted_by` is the staff member's audit name
-- (`admin:<email>`, `account:<id>`)
CREATE TABLE account_roles (
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  role           TEXT NOT NULL,
  granted_at     INTEGER NOT NULL,
  granted_by     TEXT NOT NULL,
  PRIMARY KEY (account_id, role)
) WITHOUT ROWID;
CREATE INDEX account_roles_role ON account_roles (role, granted_at);

CREATE TABLE account_logins (
  provider       TEXT NOT NULL CHECK (provider IN ('discord', 'google')),
  subject        TEXT NOT NULL,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  created_at     INTEGER NOT NULL,
  last_used_at   INTEGER NOT NULL,
  profile        TEXT,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX account_logins_account ON account_logins (account_id);
-- an account has at most one login per provider
CREATE UNIQUE INDEX account_logins_one_per_provider ON account_logins (account_id, provider);

-- discord linked roles (src/platform/features/discord/roles.ts), keyed by discord id: a user who connected the app
-- from a server's linked roles. each sync reads the account through account_logins, and tokens are sealed with
-- SESSION_KEY (src/platform/auth/seal.ts)
CREATE TABLE discord_roles (
  discord_id     TEXT PRIMARY KEY,
  access_token   TEXT NOT NULL,
  refresh_token  TEXT NOT NULL,
  expires_at     INTEGER NOT NULL,                       -- the access token's expiry
  tier           INTEGER,                                -- the tier discord last accepted; null before the first push
  due            INTEGER NOT NULL DEFAULT 1 CHECK (due IN (0, 1)),  -- 1 puts the row first in the next sync pass
  checked_at     INTEGER NOT NULL,
  linked_at      INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX discord_roles_due ON discord_roles (discord_id) WHERE due = 1;
CREATE INDEX discord_roles_checked ON discord_roles (checked_at);

-- drive sync's grant from google sign-in (src/platform/features/google/accountDrive.ts): the subject of the google
-- login that granted the app data scope, and its refresh token sealed with SESSION_KEY (src/platform/auth/seal.ts).
-- google sign-in without the scope, removing the google login and deleting the account delete the row
CREATE TABLE google_drive (
  account_id     TEXT PRIMARY KEY REFERENCES accounts (id),
  subject        TEXT NOT NULL,
  refresh_token  TEXT NOT NULL,
  granted_at     INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE account_uids (
  uid            TEXT PRIMARY KEY REFERENCES players (uid),
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  claim_id       TEXT NOT NULL REFERENCES claims (id),
  linked_at      INTEGER NOT NULL
);
CREATE INDEX account_uids_account ON account_uids (account_id);

CREATE TABLE oauth_states (
  state_hash     TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  verifier       TEXT NOT NULL,
  return_to      TEXT NOT NULL,
  token_hash     TEXT,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);
CREATE INDEX oauth_states_expiry ON oauth_states (expires_at);

-- social

CREATE TABLE follows (
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  kind           TEXT NOT NULL CHECK (kind IN ('player', 'board')),
  target         TEXT NOT NULL,                          -- a uid or a resonator id
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (account_id, kind, target)
) WITHOUT ROWID;
CREATE INDEX follows_target ON follows (kind, target);

CREATE TABLE bookmarks (
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  build_id       TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  PRIMARY KEY (account_id, build_id)
) WITHOUT ROWID;
CREATE INDEX bookmarks_build ON bookmarks (build_id);

-- blocks between people (accounts), covering every uid of the blocked account
CREATE TABLE blocks (
  id               TEXT PRIMARY KEY,                     -- identifies the block for lifting it without naming the blocked person
  account_id       TEXT NOT NULL REFERENCES accounts (id),
  blocked_account  TEXT NOT NULL REFERENCES accounts (id),
  created_at       INTEGER NOT NULL,
  UNIQUE (account_id, blocked_account)
);
CREATE INDEX blocks_blocked ON blocks (blocked_account);

CREATE TABLE notifications (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  kind           TEXT NOT NULL CHECK (kind IN ('sanction', 'media', 'scored', 'dethroned', 'appeal', 'uid_moved')),
  subject_id     TEXT NOT NULL,
  build_id       TEXT,
  actor_uid      TEXT,
  count          INTEGER NOT NULL DEFAULT 1,
  data           TEXT,
  created_at     INTEGER NOT NULL,
  read_at        INTEGER
);
CREATE INDEX notifications_account ON notifications (account_id, created_at);
CREATE INDEX notifications_build ON notifications (build_id) WHERE build_id IS NOT NULL;
CREATE UNIQUE INDEX notifications_gather ON notifications (account_id, kind, subject_id) WHERE read_at IS NULL;
CREATE INDEX notifications_created ON notifications (created_at);
CREATE INDEX notifications_read ON notifications (read_at) WHERE read_at IS NOT NULL;

-- documents, media, presets

CREATE TABLE documents (
  kind           TEXT NOT NULL CHECK (kind IN ('profile', 'featured', 'card', 'views')),
  owner_id       TEXT NOT NULL,                          -- an account id (profile, featured, views), or account:resonator (card)
  schema_ver     INTEGER NOT NULL,
  body           TEXT NOT NULL,
  updated_at     INTEGER NOT NULL,
  reviewed_at    INTEGER,
  reviewed_by    TEXT,
  PRIMARY KEY (kind, owner_id)
);
CREATE INDEX documents_review ON documents (reviewed_at, updated_at);

CREATE TABLE media (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  purpose        TEXT NOT NULL CHECK (purpose IN ('avatar', 'banner', 'card')),
  r2_key         TEXT NOT NULL,
  content_type   TEXT NOT NULL,
  byte_size      INTEGER NOT NULL,
  sha256         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'deleted')),
  created_at     INTEGER NOT NULL,
  reviewed_at    INTEGER,
  reviewed_by    TEXT
);
CREATE INDEX media_account ON media (account_id, created_at);
CREATE INDEX media_review ON media (status, created_at);

CREATE TABLE card_presets (
  id             TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  name           TEXT NOT NULL,
  style          TEXT NOT NULL,
  shared         INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX card_presets_account ON card_presets (account_id, updated_at);

-- moderation

-- a report on a build, or on a card refused for its uid alone; staff enter that uid (POST /admin/cards/:id/uid),
-- which places the build and fills in build_id
CREATE TABLE reports (
  id               TEXT PRIMARY KEY,
  build_id         TEXT,                                 -- null until a card report's build is placed
  card_id          TEXT,                                 -- set for a report the reader filed about a refused card
  -- the uid of the reported build's owner, for reading a player's reports without their boards
  subject_uid      TEXT,
  reason           TEXT NOT NULL CHECK (reason IN ('misread', 'not_owner', 'abuse', 'other')),
  details          TEXT,
  reporter_account TEXT,                                 -- null for a signed-out report
  status           TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolution       TEXT,
  created_at       INTEGER NOT NULL,
  resolved_at      INTEGER,
  assigned_to      TEXT,
  assigned_at      INTEGER,
  -- the doubts an automatic read report raised (a json list of ReportCheck), null for a report a person filed
  checks           TEXT,
  -- what an ai check read for the report's doubt, as json ({ name, agrees }), or null
  suggestion       TEXT,
  CHECK (build_id IS NOT NULL OR card_id IS NOT NULL)
);
CREATE INDEX reports_open ON reports (status, created_at);
CREATE INDEX reports_build ON reports (build_id);
CREATE INDEX reports_subject ON reports (subject_uid, created_at);
CREATE INDEX reports_card ON reports (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX reports_checks ON reports (status, created_at) WHERE checks IS NOT NULL;

CREATE TABLE report_notes (
  id             TEXT PRIMARY KEY,
  report_id      TEXT NOT NULL REFERENCES reports (id),
  author         TEXT NOT NULL,
  body           TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);
CREATE INDEX report_notes_report ON report_notes (report_id, created_at);

CREATE TABLE sanctions (
  id             TEXT PRIMARY KEY,
  subject_kind   TEXT NOT NULL CHECK (subject_kind IN ('uid', 'account')),
  subject_id     TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('warn', 'mute', 'suspend', 'ban')),
  reason         TEXT NOT NULL,
  report_id      TEXT REFERENCES reports (id),
  issued_by      TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER,
  lifted_at      INTEGER,
  lifted_by      TEXT,
  CHECK (kind <> 'suspend' OR expires_at IS NOT NULL),
  CHECK (kind NOT IN ('warn', 'ban') OR expires_at IS NULL)
);
CREATE INDEX sanctions_subject ON sanctions (subject_kind, subject_id, created_at);

CREATE TABLE appeals (
  id             TEXT PRIMARY KEY,
  sanction_id    TEXT NOT NULL REFERENCES sanctions (id),
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  body           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('open', 'upheld', 'granted')),
  response       TEXT,
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  decided_by     TEXT
);
CREATE UNIQUE INDEX appeals_one_open ON appeals (sanction_id) WHERE status = 'open';
CREATE INDEX appeals_status ON appeals (status, created_at);

-- staff and account actions; a build's lifecycle events are stored on its board and a card's on its registry shard
CREATE TABLE audit_log (
  id             TEXT PRIMARY KEY,
  at             INTEGER NOT NULL,
  actor_kind     TEXT NOT NULL CHECK (actor_kind IN ('uid', 'account', 'admin', 'system')),
  actor_id       TEXT,
  action         TEXT NOT NULL,
  subject_kind   TEXT NOT NULL,
  subject_id     TEXT NOT NULL,
  data           TEXT
);
CREATE INDEX audit_actor ON audit_log (actor_kind, actor_id, at);
CREATE INDEX audit_subject ON audit_log (subject_kind, subject_id, at);

CREATE VIEW banned_uids AS SELECT DISTINCT subject_id AS uid FROM sanctions
  WHERE subject_kind = 'uid' AND kind = 'ban' AND lifted_at IS NULL;
CREATE VIEW listed_players AS SELECT * FROM players
  WHERE uid NOT IN (SELECT uid FROM banned_uids);

-- every ai check (src/platform/ai): the task, what it looked at, the model and prompt version, the answer, its cost
-- and what the feature did with it. the same input under the same task, model and prompt reuses its answer

CREATE TABLE ai_checks (
  id            TEXT PRIMARY KEY,
  task          TEXT NOT NULL,
  subject_kind  TEXT NOT NULL,
  subject_id    TEXT NOT NULL,
  input_sha256  TEXT NOT NULL,
  model         TEXT NOT NULL,
  prompt_ver    TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('shadow', 'on')),
  output        TEXT,
  error         TEXT,
  outcome       TEXT CHECK (outcome IN ('agreed', 'disagreed', 'filled', 'suggested')),
  neurons       REAL NOT NULL DEFAULT 0,
  ms            INTEGER NOT NULL DEFAULT 0,
  at            INTEGER NOT NULL
);
CREATE INDEX ai_checks_input ON ai_checks (task, input_sha256, model, prompt_ver, at);
CREATE INDEX ai_checks_task ON ai_checks (task, at);
CREATE INDEX ai_checks_subject ON ai_checks (subject_kind, subject_id, at);

-- rulesets

CREATE TABLE settings (
  key            TEXT PRIMARY KEY,                       -- 'live_ruleset'
  value          TEXT NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE rulesets (
  id             TEXT PRIMARY KEY,                       -- e.g. '2026-11a'
  -- the ruleset's number on the boards (tables s<no>, e<no>, ...), unique across all rulesets
  no             INTEGER NOT NULL UNIQUE,
  game_ver       TEXT NOT NULL,
  engine_ver     TEXT NOT NULL,
  rotation_ver   TEXT NOT NULL,
  manifest_key   TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('building', 'live', 'archived')),
  created_at     INTEGER NOT NULL,
  live_at        INTEGER,
  archived_at    INTEGER,
  fingerprint    TEXT,
  scorer         TEXT
);

-- a ruleset's scenarios, numbered per resonator; a board cell is (rs, cell)
CREATE TABLE scenarios (
  id             TEXT PRIMARY KEY,                       -- '<ruleset>:<resonator>:<team>:<weapon>'
  rs             INTEGER NOT NULL,
  ruleset_id     TEXT NOT NULL REFERENCES rulesets (id),
  resonator_id   TEXT NOT NULL,
  cell           INTEGER NOT NULL,
  team_id        TEXT NOT NULL,
  recipe_sha256  TEXT NOT NULL,
  team_key       TEXT NOT NULL,
  team_rank      INTEGER NOT NULL,
  weapon_id      TEXT NOT NULL,
  weapon_rank    INTEGER NOT NULL,
  weapon_role    TEXT NOT NULL CHECK (weapon_role IN ('signature', 'primary', 'alternative', 'standard')),
  members        TEXT NOT NULL,                          -- json: member resonator ids in slot order
  data_fingerprint TEXT,
  UNIQUE (rs, resonator_id, cell)
);
CREATE INDEX scenarios_lookup ON scenarios (ruleset_id, resonator_id);

CREATE TABLE rollouts (
  ruleset_id     TEXT PRIMARY KEY REFERENCES rulesets (id),
  from_ruleset   TEXT REFERENCES rulesets (id),
  status         TEXT NOT NULL CHECK (status IN ('scoring', 'done', 'cancelled')),
  -- reuse: an old score is reused when its reads are unchanged and the scorer or its check confirms it; none: every
  -- build is scored again
  keep           TEXT NOT NULL DEFAULT 'reuse' CHECK (keep IN ('reuse', 'none')),
  boards         INTEGER NOT NULL DEFAULT 0,             -- number of boards its rollout started on
  started_by     TEXT NOT NULL,
  started_at     INTEGER NOT NULL,
  live_at        INTEGER,
  finished_at    INTEGER
);

-- each rollout the governor runs (features/rulesets/governor): its window, the time each phase began (phases, json),
-- builds scored and carried boards, rates in builds a second, deliveries refused by overloaded boards, the slowest D1
-- outbox batch, and the bottleneck each time it changed (bottlenecks, json [at, name] pairs). advanceRollouts skips
-- running rows, which the governor updates; finished rows are read for the next estimate
CREATE TABLE IF NOT EXISTS rollout_runs (
  ruleset_id    TEXT PRIMARY KEY,
  profile       TEXT NOT NULL CHECK (profile IN ('window', 'background')),
  outcome       TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'live', 'aborted')),
  phase         TEXT NOT NULL,
  scheduled_at  INTEGER NOT NULL,
  starts_at     INTEGER NOT NULL,
  window_ms     INTEGER NOT NULL,
  estimate_ms   INTEGER,
  builds        INTEGER NOT NULL DEFAULT 0,
  carried       INTEGER NOT NULL DEFAULT 0,
  peak_rate     REAL NOT NULL DEFAULT 0,
  mean_rate     REAL,
  overloaded    INTEGER NOT NULL DEFAULT 0,
  d1_peak_ms    INTEGER NOT NULL DEFAULT 0,
  phases        TEXT NOT NULL DEFAULT '{}',
  bottlenecks   TEXT NOT NULL DEFAULT '[]',
  started_by    TEXT,
  updated_at    INTEGER NOT NULL
);

-- the boards a rollout carries over (features/rulesets/carry.ts): their scenarios, anchors and read units are equal
-- on both rulesets, so go-live renames their tables (BoardStore.carryLive) without a rescore
CREATE TABLE rollout_carry (
  ruleset_id    TEXT NOT NULL,
  resonator_id  TEXT NOT NULL,
  PRIMARY KEY (ruleset_id, resonator_id)
) WITHOUT ROWID;

-- the namespace a generator's stored rotation programs are keyed under (rotationStore.ts), written when a rollout
-- starts. a generator whose check found every sampled program unchanged uses the namespace of the generator it
-- replaced; any other has no row and keys under its own hash
CREATE TABLE program_namespaces (
  generator   TEXT PRIMARY KEY,        -- a generator code hash (fingerprint.mjs generatorBundleHash)
  namespace   TEXT NOT NULL,           -- the generator hash its programs are stored under
  ruleset_id  TEXT NOT NULL,           -- the ruleset whose rollout found the programs unchanged
  at          INTEGER NOT NULL
);

CREATE TABLE ruleset_checks (
  ruleset_id     TEXT NOT NULL REFERENCES rulesets (id),
  from_ruleset   TEXT NOT NULL REFERENCES rulesets (id),
  scorer         TEXT NOT NULL,
  samples        INTEGER NOT NULL,
  differing      INTEGER NOT NULL,
  checked_by     TEXT NOT NULL,
  checked_at     INTEGER NOT NULL,
  PRIMARY KEY (ruleset_id, from_ruleset)
);

-- a sample check's result per scenario (features/rulesets/checks.ts): how many stored live-ruleset scores the new
-- scorer rescored and how many differed. a rollout reuses the scenario's scores when none differed, or only the
-- scores with an unchanged program when those matched (same_program > 0, program_differing 0) (BoardDO.cellsOf,
-- scorer/reuse.ts); ruleset_checks stores the totals
CREATE TABLE ruleset_check_scenarios (
  ruleset_id     TEXT NOT NULL REFERENCES rulesets (id),
  from_ruleset   TEXT NOT NULL REFERENCES rulesets (id),
  -- the scenario id without its ruleset prefix: '<resonator>:<team>:<weapon>'
  key            TEXT NOT NULL,
  scorer         TEXT NOT NULL,
  samples        INTEGER NOT NULL,
  differing      INTEGER NOT NULL,
  checked_at     INTEGER NOT NULL,
  same_program   INTEGER NOT NULL DEFAULT 0,
  program_differing INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ruleset_id, from_ruleset, key)
) WITHOUT ROWID;

-- test data

CREATE TABLE seed_batches (
  id             TEXT PRIMARY KEY,
  label          TEXT NOT NULL,
  mode           TEXT NOT NULL CHECK (mode IN ('scored', 'written')),
  created_at     INTEGER NOT NULL,
  players        INTEGER NOT NULL DEFAULT 0,
  accounts       INTEGER NOT NULL DEFAULT 0,
  builds         INTEGER NOT NULL DEFAULT 0,
  uid_from       TEXT,
  uid_to         TEXT,
  -- each batch takes a range of build locals shared by every board (src/leaderboard/features/devdata/seed.ts), and a
  -- board drops a batch by range; purged_boards is a json list of the boards a purge has finished
  local_from     INTEGER,
  local_to       INTEGER,
  purged_boards  TEXT
);

-- projections, written only from the boards' outboxes (src/leaderboard/db/projections.ts)

-- each board's live summary: its size and its #1 builds
CREATE TABLE boards (
  resonator_id   TEXT PRIMARY KEY,
  ruleset_id     TEXT NOT NULL,
  total          INTEGER NOT NULL,
  top            TEXT NOT NULL,                          -- json: public ids of the builds tied at #1
  top_score      REAL,
  updated_at     INTEGER NOT NULL,
  -- the board's first row (src/leaderboard/shared/board.ts HeadRow, json), written with its summary for the boards
  -- index; null until the board's first write
  head           TEXT
);

-- a player's standing on each board with their builds, read by profiles, history and social
CREATE TABLE player_boards (
  uid            TEXT NOT NULL,
  resonator_id   TEXT NOT NULL,
  standing       INTEGER NOT NULL,                       -- stored build count
  active         TEXT,                                   -- public id of the best build anyone may see, ranked or not
  listed         TEXT,                                   -- public id of the best build ranked on the board
  listed_at      INTEGER,
  sequence       INTEGER,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (uid, resonator_id)
) WITHOUT ROWID;
CREATE INDEX player_boards_listed ON player_boards (resonator_id, listed_at) WHERE listed IS NOT NULL;
CREATE INDEX player_boards_active ON player_boards (active) WHERE active IS NOT NULL;

-- counters updated by triggers: kept_builds is the stored builds across all boards, for the activity page's "ranked /
-- unranked" line; boards_changes and uploads_changes count writes to boards and recent_uploads and version the cached
-- boards index and activity feed (src/leaderboard/features/boards/versions.ts); people_changes counts changes to how
-- a person shows (name, profile or card document, reviewed image, role, profile address, linked uid) and versions the
-- names and looks the page polls
CREATE TABLE totals (
  key  TEXT PRIMARY KEY,
  n    INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO totals (key, n) VALUES ('kept_builds', 0), ('boards_changes', 0), ('uploads_changes', 0), ('people_changes', 0);

-- triggers on player_boards, for every writer (projections, seeds, purges): totals.kept_builds, and the player's
-- builds, listed_boards and boards_changes
CREATE TRIGGER player_boards_kept_in AFTER INSERT ON player_boards
BEGIN
  UPDATE totals SET n = n + NEW.standing WHERE key = 'kept_builds';
END;

CREATE TRIGGER player_boards_kept_out AFTER DELETE ON player_boards
BEGIN
  UPDATE totals SET n = n - OLD.standing WHERE key = 'kept_builds';
END;

CREATE TRIGGER player_boards_kept_move AFTER UPDATE OF standing ON player_boards WHEN OLD.standing <> NEW.standing
BEGIN
  UPDATE totals SET n = n + NEW.standing - OLD.standing WHERE key = 'kept_builds';
END;

CREATE TRIGGER player_boards_shown_in AFTER INSERT ON player_boards
BEGIN
  UPDATE players SET builds = builds + NEW.standing, listed_boards = listed_boards + (NEW.active IS NOT NULL) WHERE uid = NEW.uid;
END;

CREATE TRIGGER player_boards_shown_out AFTER DELETE ON player_boards
BEGIN
  UPDATE players SET builds = builds - OLD.standing, listed_boards = listed_boards - (OLD.active IS NOT NULL) WHERE uid = OLD.uid;
END;

CREATE TRIGGER player_boards_shown_move AFTER UPDATE OF standing, active ON player_boards
  WHEN OLD.standing <> NEW.standing OR (OLD.active IS NULL) <> (NEW.active IS NULL)
BEGIN
  UPDATE players SET builds = builds + NEW.standing - OLD.standing,
    listed_boards = listed_boards + (NEW.active IS NOT NULL) - (OLD.active IS NOT NULL) WHERE uid = NEW.uid;
END;

CREATE TRIGGER player_boards_change_in AFTER INSERT ON player_boards
BEGIN
  UPDATE players SET boards_changes = boards_changes + 1 WHERE uid = NEW.uid;
END;

CREATE TRIGGER player_boards_change_move AFTER UPDATE ON player_boards
BEGIN
  UPDATE players SET boards_changes = boards_changes + 1 WHERE uid = NEW.uid;
END;

CREATE TRIGGER player_boards_change_out AFTER DELETE ON player_boards
BEGIN
  UPDATE players SET boards_changes = boards_changes + 1 WHERE uid = OLD.uid;
END;

CREATE TRIGGER boards_change_in AFTER INSERT ON boards
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'boards_changes';
END;

CREATE TRIGGER boards_change_move AFTER UPDATE ON boards
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'boards_changes';
END;

CREATE TRIGGER boards_change_out AFTER DELETE ON boards
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'boards_changes';
END;

-- recent uploads for the activity page and follow feeds, pruned after 90 days
CREATE TABLE recent_uploads (
  build_id       TEXT PRIMARY KEY,
  uid            TEXT NOT NULL,
  resonator_id   TEXT NOT NULL,
  at             INTEGER NOT NULL,
  shown          INTEGER NOT NULL CHECK (shown IN (0, 1))
);
CREATE INDEX recent_uploads_at ON recent_uploads (at) WHERE shown = 1;
CREATE INDEX recent_uploads_uid ON recent_uploads (uid, at);
CREATE INDEX recent_uploads_board ON recent_uploads (resonator_id, at) WHERE shown = 1;
CREATE INDEX recent_uploads_age ON recent_uploads (at);

-- shown uploads counted per 15 minutes for the activity strip, updated by triggers for every writer (projections,
-- seeds, purges, pruning); slots last as long as the uploads they count (90 days)
CREATE TABLE upload_slots (
  q        INTEGER PRIMARY KEY,
  entries  INTEGER NOT NULL
);

CREATE TRIGGER recent_uploads_slot_in AFTER INSERT ON recent_uploads WHEN NEW.shown = 1
BEGIN
  INSERT INTO upload_slots (q, entries) VALUES (NEW.at / 900000, 1)
    ON CONFLICT (q) DO UPDATE SET entries = entries + 1;
END;

CREATE TRIGGER recent_uploads_slot_out AFTER DELETE ON recent_uploads WHEN OLD.shown = 1
BEGIN
  UPDATE upload_slots SET entries = entries - 1 WHERE q = OLD.at / 900000;
END;

CREATE TRIGGER recent_uploads_slot_move AFTER UPDATE OF at, shown ON recent_uploads
  WHEN OLD.shown <> NEW.shown OR (NEW.shown = 1 AND OLD.at / 900000 <> NEW.at / 900000)
BEGIN
  UPDATE upload_slots SET entries = entries - 1 WHERE OLD.shown = 1 AND q = OLD.at / 900000;
  INSERT INTO upload_slots (q, entries) SELECT NEW.at / 900000, 1 WHERE NEW.shown = 1
    ON CONFLICT (q) DO UPDATE SET entries = entries + 1;
END;

CREATE TRIGGER recent_uploads_change_in AFTER INSERT ON recent_uploads
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'uploads_changes';
END;

CREATE TRIGGER recent_uploads_change_move AFTER UPDATE ON recent_uploads
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'uploads_changes';
END;

CREATE TRIGGER recent_uploads_change_out AFTER DELETE ON recent_uploads
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'uploads_changes';
END;

CREATE TRIGGER documents_people_in AFTER INSERT ON documents WHEN NEW.kind IN ('profile', 'featured', 'card')
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER documents_people_move AFTER UPDATE ON documents WHEN NEW.kind IN ('profile', 'featured', 'card') AND OLD.body IS NOT NEW.body
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER documents_people_out AFTER DELETE ON documents WHEN OLD.kind IN ('profile', 'featured', 'card')
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER players_people_move AFTER UPDATE OF last_name, hide_uid, anonymous, ver ON players
  WHEN OLD.last_name IS NOT NEW.last_name OR OLD.hide_uid <> NEW.hide_uid OR OLD.anonymous <> NEW.anonymous OR OLD.ver <> NEW.ver
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER media_people_move AFTER UPDATE OF status ON media WHEN OLD.status <> NEW.status
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_roles_people_in AFTER INSERT ON account_roles
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_roles_people_out AFTER DELETE ON account_roles
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_slugs_people_in AFTER INSERT ON account_slugs
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_slugs_people_move AFTER UPDATE OF until ON account_slugs
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_uids_people_in AFTER INSERT ON account_uids
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER account_uids_people_out AFTER DELETE ON account_uids
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

-- builds read from an uploaded image and awaiting staff verification; the row is deleted once the build is verified,
-- hidden or deleted
CREATE TABLE unverified_builds (
  build_id      TEXT PRIMARY KEY,
  uid           TEXT NOT NULL,
  at            INTEGER NOT NULL         -- when the build was uploaded
) WITHOUT ROWID;
CREATE INDEX unverified_builds_at ON unverified_builds (at);

-- applied outbox batches, so a resent batch applies once
CREATE TABLE board_sync (
  resonator_id   TEXT NOT NULL,
  first_seq      INTEGER NOT NULL,
  last_seq       INTEGER NOT NULL,
  at             INTEGER NOT NULL,
  PRIMARY KEY (resonator_id, first_seq)
) WITHOUT ROWID;
CREATE INDEX board_sync_at ON board_sync (at);
