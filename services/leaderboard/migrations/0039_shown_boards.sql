-- Author: Runor Ewhro
-- description: counts in players.listed_boards every board where a player has a visible build, ranked or not
--              (player_boards.active), for the profiles index. the player_boards_shown_* triggers replace
--              player_boards_profile_*, and the counts are recomputed from the rows; 0001_init.sql creates the same
--              schema (hence `IF EXISTS` and `IF NOT EXISTS`)
DROP TRIGGER IF EXISTS player_boards_profile_in;
DROP TRIGGER IF EXISTS player_boards_profile_out;
DROP TRIGGER IF EXISTS player_boards_profile_move;

CREATE TRIGGER IF NOT EXISTS player_boards_shown_in AFTER INSERT ON player_boards
BEGIN
  UPDATE players SET builds = builds + NEW.standing, listed_boards = listed_boards + (NEW.active IS NOT NULL) WHERE uid = NEW.uid;
END;

CREATE TRIGGER IF NOT EXISTS player_boards_shown_out AFTER DELETE ON player_boards
BEGIN
  UPDATE players SET builds = builds - OLD.standing, listed_boards = listed_boards - (OLD.active IS NOT NULL) WHERE uid = OLD.uid;
END;

CREATE TRIGGER IF NOT EXISTS player_boards_shown_move AFTER UPDATE OF standing, active ON player_boards
  WHEN OLD.standing <> NEW.standing OR (OLD.active IS NULL) <> (NEW.active IS NULL)
BEGIN
  UPDATE players SET builds = builds + NEW.standing - OLD.standing,
    listed_boards = listed_boards + (NEW.active IS NOT NULL) - (OLD.active IS NOT NULL) WHERE uid = NEW.uid;
END;

UPDATE players SET listed_boards = (SELECT COUNT(*) FROM player_boards pb WHERE pb.uid = players.uid AND pb.active IS NOT NULL);
