-- Author: Runor Ewhro
-- description: discord_roles: discord linked roles (src/features/discord/roles.ts), also created by 0001_init.sql
--              (hence `IF NOT EXISTS`)
CREATE TABLE IF NOT EXISTS discord_roles (
  discord_id     TEXT PRIMARY KEY,
  access_token   TEXT NOT NULL,
  refresh_token  TEXT NOT NULL,
  expires_at     INTEGER NOT NULL,
  tier           INTEGER,
  due            INTEGER NOT NULL DEFAULT 1 CHECK (due IN (0, 1)),
  checked_at     INTEGER NOT NULL,
  linked_at      INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS discord_roles_due ON discord_roles (discord_id) WHERE due = 1;
CREATE INDEX IF NOT EXISTS discord_roles_checked ON discord_roles (checked_at);
