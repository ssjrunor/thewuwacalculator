/*
  Author: Runor Ewhro
  description: drive sync through the account: a google sign-in that approves the app data scope saves its refresh
               token, sealed, as the account's drive grant, and POST /account/google/drive returns a fresh access
               token for drive sync in any browser signed in to the account. the app reads `drive` on the account
               summary.
*/

// google sign-in without the scope deletes the grant, as do removing the google login and deleting the account
// (db/accounts.ts), or google refusing the refresh token
// a curator acting as the account never receives a token

import type { ApiEnv } from '../../../env.ts'
import { DRIVE_APPDATA_SCOPE, type Identified } from '../../auth/oauth.ts'
import { GOOGLE_TOKEN_URL, tokenRequest } from '../../auth/oauthToken.ts'
import { seal, unseal } from '../../auth/seal.ts'
import { refuseWhileActing } from '../../auth/acting.ts'
import { requireAccount } from '../../auth/sessions.ts'
import { HttpError, json } from '../../http/envelope.ts'
import type { Route, RouteContext } from '../../http/router.ts'
import { loginsOf, type ProviderProfile } from '../../db/accounts.ts'

const SEAL = 'google_drive'

interface GrantRow {
  account_id: string
  subject: string
  // sealed with SESSION_KEY
  refresh_token: string
  granted_at: number
}

const grantOf = (db: D1Database, accountId: string) =>
  db.prepare('SELECT * FROM google_drive WHERE account_id = ?').bind(accountId).first<GrantRow>()

export const dropDriveGrantStatement = (db: D1Database, accountId: string) =>
  db.prepare('DELETE FROM google_drive WHERE account_id = ?').bind(accountId)

// whether the account has a drive grant, for its summary
export const hasDriveGrant = async (db: D1Database, accountId: string): Promise<boolean> =>
  Boolean(await db.prepare('SELECT 1 FROM google_drive WHERE account_id = ?').bind(accountId).first())

// the statement updating the drive grant at google sign-in: saved when the user approved the app data scope and
// google sent a refresh token, deleted when the scope was left unticked, and unchanged when there is no grant to read
export async function driveGrantStatement(env: Pick<ApiEnv, 'DB' | 'SESSION_KEY'>, accountId: string, identified: Identified,
  now: number): Promise<D1PreparedStatement | null> {
  const { grant, subject } = identified
  if (!grant) return null
  if (!grant.scopes.includes(DRIVE_APPDATA_SCOPE)) return dropDriveGrantStatement(env.DB, accountId)
  if (!grant.refreshToken) return null
  return env.DB.prepare(`INSERT INTO google_drive (account_id, subject, refresh_token, granted_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (account_id) DO UPDATE SET subject = excluded.subject, refresh_token = excluded.refresh_token, granted_at = excluded.granted_at`)
    .bind(accountId, subject, await seal(env.SESSION_KEY, SEAL, grant.refreshToken), now)
}

// POST /account/google/drive: a fresh access token from the account's drive grant, in the body drive sync stores
// (google's token json with `user`): the google login's name and picture, without an email
async function driveToken(context: RouteContext): Promise<Response> {
  const { env } = context
  const session = await requireAccount(context)
  refuseWhileActing(session)
  const row = await grantOf(env.DB, session.accountId)
  const refresh = row && await unseal(env.SESSION_KEY, SEAL, row.refresh_token)
  if (!row || !refresh) throw new HttpError('not_found', "drive isn't connected to this account")
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new HttpError('unavailable', 'google sign-in is not configured')

  let response: Response
  try {
    response = await tokenRequest(GOOGLE_TOKEN_URL, { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
      { refresh_token: refresh, grant_type: 'refresh_token' }, context.services.google)
  } catch (error) {
    console.error('google drive token refresh failed', error)
    throw new HttpError('unavailable', "google didn't answer, try again in a moment")
  }
  const tokens = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) {
    // delete a revoked or expired grant, so the account shows drive as off
    if (tokens.error === 'invalid_grant') {
      await dropDriveGrantStatement(env.DB, session.accountId).run()
      throw new HttpError('not_found', "drive isn't connected to this account anymore")
    }
    throw new HttpError('unavailable', "google didn't answer, try again in a moment")
  }

  const login = (await loginsOf(env.DB, session.accountId)).find((one) => one.provider === 'google' && one.subject === row.subject)
  const profile = login?.profile ? JSON.parse(login.profile) as ProviderProfile : null
  return json({ access_token: tokens.access_token, expires_in: tokens.expires_in, token_type: tokens.token_type, scope: tokens.scope,
    user: { sub: row.subject, name: profile?.name ?? undefined, picture: profile?.avatarUrl ?? undefined } })
}

export const accountDriveRoutes: readonly Route[] = [
  ['POST', '/account/google/drive', driveToken, { writes: false }],
]
