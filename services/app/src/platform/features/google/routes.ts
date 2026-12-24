/*
  Author: Runor Ewhro
  description: drive sync's google sign-in: POST /exchange-code exchanges a sign-in code for tokens and the google
               user, POST /refresh-token renews an access token (drive.ts). neither writes the app's data, so both
               respond in every service mode except closed.
*/

import { json } from '../../http/envelope.ts'
import type { Route, RouteContext } from '../../http/router.ts'
import { exchangeCode, fieldsOf, refreshToken, type DriveClient, type DriveReply } from './drive.ts'

// the app's google client; a code's redirect address is the page's, which the app sends, else the app's address
const clientOf = ({ env }: RouteContext): DriveClient =>
  ({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: `${env.APP_ORIGIN}/` })

const answer = (call: (client: DriveClient, fields: Record<string, unknown>) => Promise<DriveReply>) =>
  async (context: RouteContext): Promise<Response> => {
    const { body, status } = await call(clientOf(context), fieldsOf(await context.request.text()))
    return json(body, { status })
  }

export const googleRoutes: readonly Route[] = [
  ['POST', '/exchange-code', answer(exchangeCode), { writes: false }],
  ['POST', '/refresh-token', answer(refreshToken), { writes: false }],
]
