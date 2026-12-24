-- Author: Runor Ewhro
-- description: moves featured builds from the app's profile document to a leaderboard `featured` document. the table
--              is rebuilt to accept the kind (sqlite cannot change a CHECK), with its index and the people_changes
--              triggers (0038), which also count featured builds. on a fresh database (0001_init.sql) it copies
--              nothing
CREATE TABLE documents_next (
  kind           TEXT NOT NULL CHECK (kind IN ('profile', 'featured', 'card', 'views')),
  owner_id       TEXT NOT NULL,
  schema_ver     INTEGER NOT NULL,
  body           TEXT NOT NULL,
  updated_at     INTEGER NOT NULL,
  reviewed_at    INTEGER,
  reviewed_by    TEXT,
  PRIMARY KEY (kind, owner_id)
);
INSERT INTO documents_next (kind, owner_id, schema_ver, body, updated_at, reviewed_at, reviewed_by)
  SELECT kind, owner_id, schema_ver, body, updated_at, reviewed_at, reviewed_by FROM documents;
DROP TABLE documents;
ALTER TABLE documents_next RENAME TO documents;
CREATE INDEX documents_review ON documents (reviewed_at, updated_at);

-- each profile's featured builds as a featured document, dated like the profile; moderators do not review the kind
INSERT INTO documents (kind, owner_id, schema_ver, body, updated_at, reviewed_at, reviewed_by)
  SELECT 'featured', owner_id, 1, json_object('builds', json_extract(body, '$.featured')), updated_at, NULL, NULL
  FROM documents WHERE kind = 'profile' AND json_array_length(body, '$.featured') > 0;
UPDATE documents SET body = json_remove(body, '$.featured') WHERE kind = 'profile' AND json_type(body, '$.featured') IS NOT NULL;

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

-- one change for the moved documents, so pages read people again
UPDATE totals SET n = n + 1 WHERE key = 'people_changes';
