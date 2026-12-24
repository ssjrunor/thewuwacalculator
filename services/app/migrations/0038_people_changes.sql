-- Author: Runor Ewhro
-- description: people_changes, the version of names and looks read by the page's pulse (src/features/boards/routes.ts
--              getPulse), and the triggers that update it, also created by 0001_init.sql (hence `IF NOT EXISTS`)
INSERT OR IGNORE INTO totals (key, n) VALUES ('people_changes', 0);

CREATE TRIGGER IF NOT EXISTS documents_people_in AFTER INSERT ON documents WHEN NEW.kind IN ('profile', 'card')
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS documents_people_move AFTER UPDATE ON documents WHEN NEW.kind IN ('profile', 'card') AND OLD.body IS NOT NEW.body
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS documents_people_out AFTER DELETE ON documents WHEN OLD.kind IN ('profile', 'card')
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS players_people_move AFTER UPDATE OF last_name, hide_uid, anonymous, ver ON players
  WHEN OLD.last_name IS NOT NEW.last_name OR OLD.hide_uid <> NEW.hide_uid OR OLD.anonymous <> NEW.anonymous OR OLD.ver <> NEW.ver
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS media_people_move AFTER UPDATE OF status ON media WHEN OLD.status <> NEW.status
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_roles_people_in AFTER INSERT ON account_roles
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_roles_people_out AFTER DELETE ON account_roles
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_slugs_people_in AFTER INSERT ON account_slugs
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_slugs_people_move AFTER UPDATE OF until ON account_slugs
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_uids_people_in AFTER INSERT ON account_uids
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;

CREATE TRIGGER IF NOT EXISTS account_uids_people_out AFTER DELETE ON account_uids
BEGIN
  UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
END;
