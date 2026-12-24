-- Author: Runor Ewhro
-- description: acting_sessions: a curator acting as an account or a uid (auth/acting.ts), also created by
--              0001_init.sql (hence `IF NOT EXISTS`)
CREATE TABLE IF NOT EXISTS acting_sessions (
  token_hash     TEXT PRIMARY KEY REFERENCES sessions (token_hash) ON DELETE CASCADE,
  acted_by       TEXT NOT NULL,
  staff_token    TEXT NOT NULL,
  uid            TEXT
) WITHOUT ROWID;
