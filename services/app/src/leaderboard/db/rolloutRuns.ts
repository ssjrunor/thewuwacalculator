/*
  Author: Runor Ewhro
  description: the records of rollouts the governor runs (rollout_runs, migrations/0040_rollout_runs.sql): one row per
               ruleset, written as its phases move and when it ends, and read for estimates.
*/

interface RolloutRunRow {
  ruleset_id: string
  profile: 'window' | 'background'
  outcome: 'running' | 'live' | 'aborted'
  phase: string
  scheduled_at: number
  starts_at: number
  window_ms: number
  estimate_ms: number | null
  builds: number
  carried: number
  peak_rate: number
  mean_rate: number | null
  overloaded: number
  d1_peak_ms: number
  // json: the time each phase began, and [at, name] each time the bottleneck changed
  phases: string
  bottlenecks: string
  started_by: string | null
  updated_at: number
}

// writes a run's row, replacing its earlier state
export const putRunStatement = (db: D1Database, row: RolloutRunRow) =>
  db.prepare(`INSERT INTO rollout_runs (ruleset_id, profile, outcome, phase, scheduled_at, starts_at, window_ms, estimate_ms, builds, carried,
      peak_rate, mean_rate, overloaded, d1_peak_ms, phases, bottlenecks, started_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (ruleset_id) DO UPDATE SET profile = excluded.profile, outcome = excluded.outcome, phase = excluded.phase,
      starts_at = excluded.starts_at, window_ms = excluded.window_ms, estimate_ms = excluded.estimate_ms, builds = excluded.builds,
      carried = excluded.carried, peak_rate = excluded.peak_rate, mean_rate = excluded.mean_rate, overloaded = excluded.overloaded,
      d1_peak_ms = excluded.d1_peak_ms, phases = excluded.phases, bottlenecks = excluded.bottlenecks, updated_at = excluded.updated_at`)
    .bind(row.ruleset_id, row.profile, row.outcome, row.phase, row.scheduled_at, row.starts_at, row.window_ms, row.estimate_ms, row.builds,
      row.carried, row.peak_rate, row.mean_rate, row.overloaded, row.d1_peak_ms, row.phases, row.bottlenecks, row.started_by, row.updated_at)

// whether the governor is running a rollout of this ruleset
export const governedRun = async (db: D1Database, rulesetId: string): Promise<boolean> =>
  !!await db.prepare(`SELECT 1 AS x FROM rollout_runs WHERE ruleset_id = ? AND outcome = 'running'`).bind(rulesetId).first()

// the latest finished runs that went live, newest first, for estimates
export async function finishedRuns(db: D1Database, limit = 5): Promise<RolloutRunRow[]> {
  const { results } = await db.prepare(`SELECT * FROM rollout_runs WHERE outcome = 'live' AND mean_rate IS NOT NULL
    ORDER BY updated_at DESC LIMIT ?`).bind(limit).all<RolloutRunRow>()
  return results
}
