/*
  Author: Runor Ewhro
  description: binding and secret types for the api and scorer workers, with the names in wrangler.jsonc and
               wrangler.scorer.jsonc.
*/

import type { AiBinding } from './platform/ai/workersAi.ts'
import type { BrowserWorker } from '@cloudflare/puppeteer'
import type { ReadMessage, ScoreMessage } from './leaderboard/shared/messages.ts'
import type { ScorePool } from './leaderboard/scorer/pool.ts'
import type { BoardDO } from './leaderboard/board/BoardDO.ts'
import type { CardRegistryDO } from './leaderboard/submissions/CardRegistryDO.ts'
import type { RolloutGovernor } from './leaderboard/features/rulesets/governor/RolloutGovernor.ts'


// the Durable Object namespaces: one board per resonator, one card registry shard per hex digit (leaderboard/shared/stubs.ts),
// and the rollout governor (leaderboard/shared/governor.ts), without which rollouts run at the idle budget
export interface ObjectBindings {
  BOARDS: DurableObjectNamespace<BoardDO>
  CARD_REGISTRY: DurableObjectNamespace<CardRegistryDO>
  GOVERNOR?: DurableObjectNamespace<RolloutGovernor>
}

// the service's state (platform/shared/status.ts); without it the service is always open
export interface StatusBindings {
  STATUS?: KVNamespace
}

interface ApiVars {
  APP_ORIGIN: string
  KURO_CARD_HOST: string
  KURO_CARD_PATH_PREFIX: string
  CARD_MAX_BYTES: string
  FRESH_CARD_MAX_AGE_S: string
  // a claim session's lifetime (no account), extended while it is used
  SESSION_TTL_S: string
  // a signed-in account session's lifetime, extended while it is used
  ACCOUNT_SESSION_TTL_S: string
  READER_URL: string
  // game data mode for the reader page: 'live' or 'beta'
  READ_MODE: string
  ACCESS_TEAM_DOMAIN: string
  ACCESS_AUD: string
  // days before a refused card's image is erased, during which a newer parser can read it again
  REFUSED_IMAGE_KEEP_DAYS: string
  // seconds a public read's version (a board's counter, a profile's, the live ruleset) is reused (platform/http/cache.ts
  // cachedVersion); unset or 0 reads the source every time
  VERSION_CACHE_S?: string
  // "1" opens the routes that load a copy of another deployment (leaderboard/features/devdata/transfer.ts)
  TRANSFER_OPEN?: string
  // "1" allows an admin to make cloned seed batches on this deployment, a staging copy's load test data
  // (leaderboard/features/devdata/seed.ts)
  SEED_OPEN?: string
  // "1" or "0" opens or closes card image uploads (POST /cards/image), overriding the contract's CARD_UPLOADS_OPEN
  CARD_UPLOADS_OPEN?: string
}

interface ApiSecrets {
  LINK_HASH_KEY: string
  SESSION_KEY: string
  TURNSTILE_SECRET: string
  // oauth clients; a provider is offered when both its values are set
  DISCORD_CLIENT_ID?: string
  DISCORD_CLIENT_SECRET?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  // the discord app's bot token, read only by PUT /admin/discord/metadata to register the linked roles metadata
  DISCORD_BOT_TOKEN?: string
  // discord webhook of the staff channel, for problems (leaderboard/features/upkeep/watch.ts); nothing is posted without it
  ALERT_WEBHOOK?: string
  // local dev only (.dev.vars): admin token for tools/lb.mjs requests to localhost; unset in deployments
  DEV_ADMIN_TOKEN?: string
  // local dev only (dev:full): the node scorer url for scenarios; the job sweep pauses while it is down
  LOCAL_SCORER_URL?: string
  // local dev only (.dev.vars): log every d1 statement slower than this many ms (src/platform/http/slowSql.ts)
  SLOW_SQL_MS?: string
  // ms staged bulk cells wait for more builds of their program before a smaller group is sent (leaderboard/board/store.ts
  // GROUP_WAIT_MS); tests set 0, which sends groups immediately
  GROUP_WAIT_MS?: string
  // ms the rollout governor waits after opening a window before the rollout starts, for the notice to reach every
  // location (leaderboard/features/rulesets/governor); 60 s when unset, and tests set 0
  GOVERNOR_SPREAD_MS?: string
}

export interface ApiEnv extends ApiVars, ApiSecrets, ObjectBindings, StatusBindings {
  DB: D1Database
  // the app's shares (platform/features/shares), the namespace the site's share pages read; without it shares return
  // 500
  SHARES?: KVNamespace
  CARDS: R2Bucket
  // copies of the database and the boards (tools/backup.mjs, leaderboard/features/upkeep/backups.ts)
  BACKUPS?: R2Bucket
  LB_DATA: R2Bucket
  READ_QUEUE: Queue<ReadMessage>
  SCORE_QUEUE: Queue<ScoreMessage>
  // lb-score-bulk: rescores and rollouts, queued apart from new builds; without it (tests) SCORE_QUEUE takes them
  SCORE_BULK_QUEUE?: Queue<ScoreMessage>
  // the scorer worker (its fetch: POST /fill), for breakdowns of lean scores (BoardDO.fill); when absent (tests), lean
  // cells stay lean
  SCORER?: Fetcher
  BROWSER: BrowserWorker
  // workers ai, for the app's ai checks (platform/ai); without it (tests, local runs) every check answers nothing and
  // its work goes to people
  AI?: AiBinding
  SUBMIT_LIMIT: RateLimit
  REPORT_LIMIT: RateLimit
}

export interface ScorerEnv extends Pick<ObjectBindings, 'BOARDS' | 'GOVERNOR'> {
  // the ruleset catalog only (a package's manifest hash); the scorer has no access to build rows
  DB: D1Database
  LB_DATA: R2Bucket
  SCORE_QUEUE: Queue<ScoreMessage>
  // lb-score-bulk: rescores; without it (tests) bulk work uses SCORE_QUEUE
  SCORE_BULK_QUEUE?: Queue<ScoreMessage>
  // local dev only (dev:full): url of tools/local-scorer.mjs, which scores scenarios outside the worker
  LOCAL_SCORER_URL?: string
  // the scoring pool (leaderboard/scorer/pool.ts), whose objects score a new build's cells in parallel; when absent (tests), the
  // consumer scores them in sequence
  SCORE_POOL?: DurableObjectNamespace<ScorePool>
  // share (0 to 1) of builds with a shared program that also generate their own for comparison; 0.02 when unset
  // (leaderboard/scorer/score.ts)
  LB_PROGRAM_CHECK?: string
  // the share (0 to 1) of builds measured by a group's compiled program that are also replayed to check it; 0.02 when
  // unset (leaderboard/scorer/score.ts)
  LB_DAMAGE_CHECK?: string
  // '0' scores bulk groups with full breakdowns (leaderboard/scorer/jobs.ts bulkDetail)
  LB_LEAN_BULK?: string
}

// the numeric vars, parsed once per request
export function limits(env: ApiVars) {
  return {
    cardMaxBytes: Number(env.CARD_MAX_BYTES),
    freshMaxAgeSeconds: Number(env.FRESH_CARD_MAX_AGE_S),
    sessionTtlMs: Number(env.SESSION_TTL_S) * 1000,
    accountSessionTtlMs: Number(env.ACCOUNT_SESSION_TTL_S) * 1000,
  }
}
