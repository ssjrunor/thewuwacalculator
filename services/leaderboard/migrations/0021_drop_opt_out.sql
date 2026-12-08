-- Author: Runor Ewhro
-- description: drops players.opted_out_at: a player unlinks a uid from their account and its builds remain. rebuilds
--              the listed-profile indexes without it (src/api/profiles.ts LISTED repeats them word for word);
--              listed_players checks only bans.

DROP INDEX players_profiles_upload;
DROP INDEX players_profiles_age;
DROP INDEX players_profiles_builds;
DROP INDEX players_profiles_name;
DROP VIEW listed_players;

ALTER TABLE players DROP COLUMN opted_out_at;

CREATE VIEW listed_players AS SELECT * FROM players
  WHERE uid NOT IN (SELECT uid FROM banned_uids);

CREATE INDEX players_profiles_upload ON players (last_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_age ON players (first_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_builds ON players (builds, last_seen_at, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
CREATE INDEX players_profiles_name ON players (last_name COLLATE NOCASE, uid)
  WHERE anonymous = 0 AND listed_boards > 0;
