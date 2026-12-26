/*
  Author: Runor Ewhro
  description: the signed-in account: provider sign-in, its login methods and linked uids, and account deletion.
               changes to its uids or discord login mark its discord role rows due
               (platform/features/discord/roles.ts). google sign-in saves or deletes the account's drive grant
               (platform/features/google/accountDrive.ts).
*/

import { APP_HOME_PATH } from '@app/property'
import type { LoginProvider, ProvidersResponse } from '@app/contract/api'
import { limits } from '../../../env.ts'
import { type AuditAction, auditStatement } from '../../db/audit.ts'
import { clientIp, HttpError, json, redirect } from '../../http/envelope.ts'
import { randomToken } from '../../shared/ids.ts'
import { endedCookie, newSessionToken, SESSION_COOKIE_MAX_AGE_S, sessionCookie } from '../../auth/cookies.ts'
import {
  deleteLoginStatement, insertAccountSessionStatement, insertAccountStatement, insertLoginStatement,
  insertOAuthStateStatement, linkOf, linkUidStatement, loginFor, loginsOf,
  setSessionAccountStatement, takeOAuthState, touchAccountStatement, touchLoginStatement, unlinkUidStatement,
  deleteAccountStatements,
} from '../../db/accounts.ts'
import { deleteSessionHoldsStatement, holdsOf } from '../../db/identity.ts'
import { dueOfAccountStatement } from '../../db/discordRoles.ts'
import { mediaOf } from '../../db/media.ts'
import { stoppedBy } from '../../db/sanctions.ts'
import { API_PREFIX, type RouteContext, type Route } from '../../http/router.ts'
import { configuredProviders, type Identified, OAUTH_STATE_TTL_MS, type OAuthProvider, pkcePair, safeReturn, stateHash } from '../../auth/oauth.ts'
import { driveGrantStatement, dropDriveGrantStatement } from '../google/accountDrive.ts'
import { meFor } from './routes.ts'
import { accountSlug } from './people.ts'
import { fillProfile } from './providerProfile.ts'
import { optionalSession, requireAccount } from '../../auth/sessions.ts'
import { refuseWhileActing } from '../../auth/acting.ts'
import { rateLimit } from '../../http/rateLimit.ts'
import { deleteAccountPeopleStatements } from '../../db/people.ts'
import { featureAccountRows } from '../extensions.ts'

const providersOf = (context: RouteContext) => context.services.oauth ?? configuredProviders(context.env)

function providerFor(context: RouteContext): { id: LoginProvider; provider: OAuthProvider } {
  const id = context.params.provider as LoginProvider
  const provider = Object.hasOwn(providersOf(context), id) ? providersOf(context)[id] : undefined
  if (!provider) throw new HttpError('not_found', "that sign-in method isn't available")
  return { id, provider }
}

const redirectUri = (context: RouteContext, provider: LoginProvider) =>
  `${context.env.APP_ORIGIN}${API_PREFIX}/auth/oauth/${provider}/callback`

async function getProviders(context: RouteContext): Promise<Response> {
  const body: ProvidersResponse = { providers: Object.keys(providersOf(context)) as LoginProvider[] }
  return json(body)
}

// GET /auth/oauth/:provider/start?return=/path: redirects to the provider and stores the return path
async function startSignIn(context: RouteContext): Promise<Response> {
  const { env, now, url } = context
  await rateLimit(env.SUBMIT_LIMIT, `signin:${clientIp(context.request)}`)
  const { id, provider } = providerFor(context)
  const session = await optionalSession(context)
  // refuse a sign-in while acting, which would add the curator's login to the target account
  refuseWhileActing(session)
  const state = randomToken(32)
  const { verifier, challenge } = await pkcePair()
  await insertOAuthStateStatement(env.DB, { state_hash: await stateHash(state), provider: id, verifier,
    return_to: safeReturn(url.searchParams.get('return')), token_hash: session?.tokenHash ?? null, expires_at: now + OAUTH_STATE_TTL_MS }, now).run()
  return redirect(provider.authorizeUrl({ state, challenge, redirectUri: redirectUri(context, id) }))
}

// GET /auth/oauth/:provider/callback: finishes sign-in and redirects to the app with a `signin=` result
async function finishSignIn(context: RouteContext): Promise<Response> {
  const { env, now, url } = context
  const db = env.DB
  const { id, provider } = providerFor(context)
  const back = (result: 'ok' | 'denied' | 'failed' | 'suspended' | 'duplicate', path = APP_HOME_PATH, cookie?: string) =>
    redirect(`${env.APP_ORIGIN}${path}${path.includes('?') ? '&' : '?'}signin=${result}`, cookie)

  const stateParam = url.searchParams.get('state')
  const state = stateParam ? await takeOAuthState(db, await stateHash(stateParam), now) : null
  if (!state || state.provider !== id) return back('failed')
  const code = url.searchParams.get('code')
  if (!code || url.searchParams.has('error')) return back('denied', state.return_to)
  let identified: Identified
  try {
    identified = await provider.identify({ code, verifier: state.verifier, redirectUri: redirectUri(context, id) })
  } catch {
    return back('failed', state.return_to)
  }
  const { subject, profile } = identified

  // the sign-in joins only the session that started it, else a new session starts. one finishing while this browser
  // acts is refused, because it would replace the curator's own session
  const current = await optionalSession(context)
  if (current?.actedBy) return back('failed', state.return_to)
  const session = current && current.tokenHash === state.token_hash ? current : null
  const login = await loginFor(db, id, subject)
  const statements: D1PreparedStatement[] = []
  const audit = (accountId: string, action: AuditAction, data?: unknown) =>
    auditStatement(db, { actorKind: 'account', actorId: accountId, action, subjectKind: 'account', subjectId: accountId, data }, now)
  let accountId: string
  if (login) {
    accountId = login.account_id
    statements.push(touchLoginStatement(db, { provider: id, subject, profile }, now), audit(accountId, 'account.sign_in', { provider: id }))
  } else if (session?.accountId) {
    // already signed in: add this provider as another login of the same account, at most one per provider
    accountId = session.accountId
    if ((await loginsOf(db, accountId)).some((other) => other.provider === id)) return back('duplicate', state.return_to)
    statements.push(insertLoginStatement(db, { provider: id, subject, accountId, profile }, now), audit(accountId, 'account.login_add', { provider: id }))
  } else {
    const made = insertAccountStatement(db, now)
    accountId = made.id
    statements.push(made.statement, insertLoginStatement(db, { provider: id, subject, accountId, profile }, now),
      audit(accountId, 'account.create', { provider: id }))
  }
  statements.push(touchAccountStatement(db, accountId, now))
  const drive = await driveGrantStatement(env, accountId, identified, now)
  if (drive) statements.push(drive)

  // link the uids from this browser's claim session to the account; account sessions store no uids
  const expiresAt = now + limits(env).accountSessionTtlMs
  let cookie: string | undefined
  if (session && !session.accountId) {
    for (const hold of await holdsOf(db, session.tokenHash)) {
      statements.push(linkUidStatement(db, { uid: hold.uid, accountId, claimId: hold.claim_id }, now),
        auditStatement(db, { actorKind: 'account', actorId: accountId, action: 'uid.link', subjectKind: 'player', subjectId: hold.uid }, now))
    }
    statements.push(deleteSessionHoldsStatement(db, session.tokenHash))
  }
  // the login and the linked uids change the account's discord roles
  statements.push(dueOfAccountStatement(db, accountId))
  if (session) {
    statements.push(setSessionAccountStatement(db, session.tokenHash, accountId, expiresAt))
  } else {
    const made = await newSessionToken(env.SESSION_KEY)
    statements.push(insertAccountSessionStatement(db, { tokenHash: made.tokenHash, accountId, now, expiresAt }))
    cookie = sessionCookie(made.token, SESSION_COOKIE_MAX_AGE_S)
  }
  await db.batch(statements)
  // a suspended account receives a session that can only read and appeal its sanctions
  const stopped = await stoppedBy(db, 'account', accountId, now)
  // a new account, or the first login with a profile, fills the account's profile from the provider's; a later login
  // copies only images never copied
  if (!stopped && profile) await fillProfile(context, accountId, !login?.profile)
  // create the account's address at its first sign-in, from the name on its profile
  await accountSlug(db, accountId, now)
  return back(stopped ? 'suspended' : 'ok', state.return_to, cookie)
}

// DELETE /account/logins/:provider: removes one sign-in method while at least one remains
async function removeLogin(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const logins = await loginsOf(db, session.accountId)
  if (!logins.some((login) => login.provider === context.params.provider)) throw new HttpError('not_found', "that sign-in method isn't available")
  if (logins.length < 2) throw new HttpError('bad_request', "keep at least one sign-in method, or you're locked out")
  // mark the rows due first, while the discord login identifies them
  await db.batch([dueOfAccountStatement(db, session.accountId), deleteLoginStatement(db, session.accountId, context.params.provider as LoginProvider),
    ...(context.params.provider === 'google' ? [dropDriveGrantStatement(db, session.accountId)] : []),
    auditStatement(db, { actorKind: 'account', actorId: session.accountId, action: 'account.login_remove', subjectKind: 'account',
      subjectId: session.accountId, data: { provider: context.params.provider } }, context.now)])
  return json(await meFor(db, session))
}

// DELETE /account/uids/:uid: unlinks the uid and removes its builds from the account's profile; linking it again
// needs a fresh card
async function unlinkUid(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const uid = context.params.uid
  if ((await linkOf(db, uid))?.account_id !== session.accountId) throw new HttpError('not_found', "that UID isn't on this account")
  await db.batch([unlinkUidStatement(db, uid), dueOfAccountStatement(db, session.accountId),
    auditStatement(db, { actorKind: 'account', actorId: session.accountId, action: 'uid.unlink', subjectKind: 'player', subjectId: uid }, context.now)])
  return json(await meFor(db, session, context.now))
}

// DELETE /account: deletes the account, its logins, profile and links, and ends its sessions; uids and their builds
// remain, and a fresh card can claim them
async function deleteAccount(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const media = await mediaOf(db, session.accountId)
  // mark the rows due first, while the discord login identifies them; the next pass sends tier 0
  await db.batch([dueOfAccountStatement(db, session.accountId), ...deleteAccountPeopleStatements(db, session.accountId),
    ...featureAccountRows(db, session.accountId),
    ...deleteAccountStatements(db, session.accountId, context.now),
    auditStatement(db, { actorKind: 'account', actorId: session.accountId, action: 'account.delete', subjectKind: 'account',
      subjectId: session.accountId, data: { media: media.length } }, context.now)])
  // delete the media rows before their r2 objects, because image reads look up the row first
  if (media.length) await context.env.CARDS.delete(media.map((item) => item.r2_key))
  // while acting, deletion ends the target's sessions, including the acting one, and not the curator's own
  return json({ ok: true }, { headers: { 'set-cookie': endedCookie(session) } })
}

export const routes: Route[] = [
  ['GET', '/auth/providers', getProviders],
  ['GET', '/auth/oauth/:provider/start', startSignIn, { writes: true }],
  ['GET', '/auth/oauth/:provider/callback', finishSignIn, { writes: true }],
  ['DELETE', '/account', deleteAccount],
  ['DELETE', '/account/logins/:provider', removeLogin],
  ['DELETE', '/account/uids/:uid', unlinkUid],
]
