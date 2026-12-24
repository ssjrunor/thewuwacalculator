/*
  Author: Runor Ewhro
  description: the share routes: POST /shares stores a share and returns its token and link, GET /shares/:token
               returns it. a share is anonymous, counted per client address (store.ts).
*/

import { clientIp } from '../../http/envelope.ts'
import type { Route } from '../../http/router.ts'
import { createShare, readShare } from './store.ts'

export const shareRoutes: readonly Route[] = [
  ['POST', '/shares', async ({ request, env, url }) => createShare(env.SHARES, await request.text(), clientIp(request), url.origin)],
  ['GET', '/shares/:token', async ({ env, params }) => readShare(env.SHARES, params.token)],
]
