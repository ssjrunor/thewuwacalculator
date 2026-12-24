-- Author: Runor Ewhro
-- description: rollout_runs records each rollout the governor runs (features/rulesets/governor): its window, phases,
--              throughput and bottlenecks, read by later estimates (lb rollout plan) and by advanceRollouts, which
--              skips running ones. 0001_init.sql creates the same table, so this one uses `IF NOT EXISTS`
CREATE TABLE IF NOT EXISTS rollout_runs (
  ruleset_id    TEXT PRIMARY KEY,
  profile       TEXT NOT NULL CHECK (profile IN ('window', 'background')),
  outcome       TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'live', 'aborted')),
  phase         TEXT NOT NULL,
  scheduled_at  INTEGER NOT NULL,
  starts_at     INTEGER NOT NULL,
  window_ms     INTEGER NOT NULL,
  estimate_ms   INTEGER,
  builds        INTEGER NOT NULL DEFAULT 0,
  carried       INTEGER NOT NULL DEFAULT 0,
  peak_rate     REAL NOT NULL DEFAULT 0,
  mean_rate     REAL,
  overloaded    INTEGER NOT NULL DEFAULT 0,
  d1_peak_ms    INTEGER NOT NULL DEFAULT 0,
  phases        TEXT NOT NULL DEFAULT '{}',
  bottlenecks   TEXT NOT NULL DEFAULT '[]',
  started_by    TEXT,
  updated_at    INTEGER NOT NULL
);
