/*
  Author: Runor Ewhro
  description: messages for failed requests: the service's own refusals, and one line each for a network failure and
               anything else.
*/

import { LbError } from './api/client'

// the message for any thrown request error, with the service's own text for a refusal
export const errorText = (error: unknown): string => {
  if (error instanceof LbError) return error.message
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return 'well... something bad happened... the leaderboard is unreachable (._.)'
  return 'something went sideways'
}

// whether the service reports no live ruleset, when no board exists
export const noRuleset = (error: unknown) => error instanceof LbError && error.code === 'not_found'
