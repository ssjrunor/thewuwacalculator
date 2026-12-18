/*
  Author: Runor Ewhro
  description: the scorer worker's module entry, exporting only the handler and the scoring pool's Durable Object
               class (scorer/pool.ts), because workerd treats every named export as an entrypoint. lb-score and
               lb-score-bulk share one consumer (scorer/queue.ts).
*/

import type { ScorerEnv } from '../env.ts'
import { consumeScores, SCORE_DLQ, settleDeadScores } from '../scorer/queue.ts'
import { scorerFetch } from '../scorer/routes.ts'
import { settleWrites } from '../scorer/session.ts'

export { ScorePool } from '../scorer/pool.ts'

export default {
  queue: (batch, env) => batch.queue === SCORE_DLQ ? settleDeadScores(batch, env, Date.now()) : consumeScores(batch, env),
  fetch: async (request, env, ctx) => {
    const response = await scorerFetch(request, env)
    ctx.waitUntil(settleWrites())
    return response
  },
} satisfies ExportedHandler<ScorerEnv, unknown>
