-- Author: Runor Ewhro
-- description: builds read from an uploaded image and waiting for staff to verify them. written by the boards' outbox
--              (src/api/projections.ts): a row goes in with the build and leaves once it is verified, hidden or
--              deleted.

CREATE TABLE unverified_builds (
  build_id      TEXT PRIMARY KEY,
  uid           TEXT NOT NULL,
  at            INTEGER NOT NULL         -- when the build was uploaded
) WITHOUT ROWID;
CREATE INDEX unverified_builds_at ON unverified_builds (at);
