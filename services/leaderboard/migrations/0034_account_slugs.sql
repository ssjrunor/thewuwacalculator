-- Author: Runor Ewhro
-- description: account_slugs: profile addresses, /leaderboard/p/<slug>, also created by 0001_init.sql (hence `IF NOT
--              EXISTS`). the maintenance pass writes existing accounts' first slugs (src/features/upkeep/maintain.ts)
CREATE TABLE IF NOT EXISTS account_slugs (
  slug           TEXT PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts (id),
  until          INTEGER
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS account_slugs_current ON account_slugs (account_id) WHERE until IS NULL;
CREATE INDEX IF NOT EXISTS account_slugs_account ON account_slugs (account_id);
