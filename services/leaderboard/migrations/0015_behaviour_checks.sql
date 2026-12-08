-- Author: Runor Ewhro
-- description: runs the new code on stored scores to find what a code change moves; code hashes only identify the
--              code. a rollout reuses an old score when the reads behind it are unchanged and either the scorer is
--              the same code or the scenario's check (api/moderation/checks.ts) found the new scorer scoring stored
--              builds alike: every sample (differing 0), or every sample whose program the new generator left
--              unchanged (same_program > 0, program_differing 0), which reuses the scores whose program is unchanged
--              (BoardDO.cellsOf, scorer/reuse.ts). a rollout reuses by reads and checks, or reuses nothing. clears
--              the scorer's split hashes (rulesets.generator_fp, evaluation_fp); the columns stay because sqlite
--              cannot drop them past the comment inside the table's definition, and the table is referenced too
--              widely to rebuild.

ALTER TABLE ruleset_check_scenarios ADD COLUMN same_program INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ruleset_check_scenarios ADD COLUMN program_differing INTEGER NOT NULL DEFAULT 0;

UPDATE rulesets SET generator_fp = NULL, evaluation_fp = NULL;
ALTER TABLE scenarios DROP COLUMN fingerprint;

CREATE TABLE rollouts_next (
  ruleset_id     TEXT PRIMARY KEY REFERENCES rulesets (id),
  from_ruleset   TEXT REFERENCES rulesets (id),
  status         TEXT NOT NULL CHECK (status IN ('scoring', 'done', 'cancelled')),
  -- reuse: old scores stand where their reads are unchanged and the scorer or its check confirms them; none: every
  -- build scores again
  keep           TEXT NOT NULL DEFAULT 'reuse' CHECK (keep IN ('reuse', 'none')),
  boards         INTEGER NOT NULL DEFAULT 0,             -- number of boards it started on
  started_by     TEXT NOT NULL,
  started_at     INTEGER NOT NULL,
  live_at        INTEGER,
  finished_at    INTEGER
);
INSERT INTO rollouts_next (ruleset_id, from_ruleset, status, keep, boards, started_by, started_at, live_at, finished_at)
  SELECT ruleset_id, from_ruleset, status, CASE keep WHEN 'none' THEN 'none' ELSE 'reuse' END, boards, started_by, started_at,
    live_at, finished_at FROM rollouts;
DROP TABLE rollouts;
ALTER TABLE rollouts_next RENAME TO rollouts;
