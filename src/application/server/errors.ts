/*
  Author: Runor Ewhro
  description: messages for failed requests to the app's server: the server's own refusals, and one line each for a
               network failure and anything else.
*/

import { ServerError } from './client'

// the message for any thrown request error, with the server's own text for a refusal
export const errorText = (error: unknown): string => {
  if (error instanceof ServerError) return error.message
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return 'well... something bad happened... the server is unreachable (._.)'
  return 'something went sideways'
}
