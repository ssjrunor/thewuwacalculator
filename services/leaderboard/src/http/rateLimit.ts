/*
  Author: Runor Ewhro
  description: refuses a request over its rate limit binding's budget for one key (an ip, a session or an account).
*/

import { HttpError } from './envelope.ts'

export async function rateLimit(limiter: RateLimit, key: string): Promise<void> {
  const { success } = await limiter.limit({ key })
  if (!success) throw new HttpError('rate_limited', 'too many requests, take a breather')
}
