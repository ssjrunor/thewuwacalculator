/*
  Author: Runor Ewhro
  description: identifies requests that failed because no scoring ruleset is active.
*/

import { ServerError } from '@/application/server/client'

// whether the server reports no live ruleset, when no board exists
export const noRuleset = (error: unknown) => error instanceof ServerError && error.code === 'not_found'
