-- Author: Runor Ewhro
-- description: drops setup uids: every uid is shown as itself unless its player chose to be anonymous. rebuilds the
--              listed-profile indexes without the setup condition (src/api/profiles.ts LISTED repeats it word for
--              word) and drops players.setup_at. release any setup uids before applying (their boards store their own
--              copy of the masked flag, which only a player sync clears).

DROP INDEX players_profiles_upload;
DROP INDEX players_profiles_age;
DROP INDEX players_profiles_builds;
DROP INDEX players_profiles_name;

ALTER TABLE players DROP COLUMN setup_at;

CREATE INDEX players_profiles_upload ON players (last_seen_at, uid)
  WHERE anonymous = 0 AND opted_out_at IS NULL AND listed_boards > 0;
CREATE INDEX players_profiles_age ON players (first_seen_at, uid)
  WHERE anonymous = 0 AND opted_out_at IS NULL AND listed_boards > 0;
CREATE INDEX players_profiles_builds ON players (builds, last_seen_at, uid)
  WHERE anonymous = 0 AND opted_out_at IS NULL AND listed_boards > 0;
CREATE INDEX players_profiles_name ON players (last_name COLLATE NOCASE, uid)
  WHERE anonymous = 0 AND opted_out_at IS NULL AND listed_boards > 0;
