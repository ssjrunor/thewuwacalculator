/*
  Author: Runor Ewhro
  description: the scorer worker's module entry, exporting only the handler and the scoring pool's Durable Object
               class (leaderboard/scorer/pool.ts), because workerd treats every named export as an entrypoint. lb-score and
               lb-score-bulk share one consumer (leaderboard/scorer/queue.ts).
*/

import type { ScorerEnv } from '../env.ts'
import { consumeScores, SCORE_DLQ, settleDeadScores } from '../leaderboard/scorer/queue.ts'
import { scorerFetch } from '../leaderboard/scorer/routes.ts'
import { settleWrites } from '../leaderboard/scorer/session.ts'

export { ScorePool } from '../leaderboard/scorer/pool.ts'

export default {
  queue: (batch, env) => batch.queue === SCORE_DLQ ? settleDeadScores(batch, env, Date.now()) : consumeScores(batch, env),
  fetch: async (request, env, ctx) => {
    const response = await scorerFetch(request, env)
    ctx.waitUntil(settleWrites())
    return response
  },
} satisfies ExportedHandler<ScorerEnv, unknown>
