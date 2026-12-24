/*
  Author: Runor Ewhro
  description: starts an acting session for a curator. POST /staff/act returns a short sealed address under /admin,
               and opening it as a page behind cloudflare access creates the session; platform/auth/acting.ts reads and ends
               it.
*/

// the session has its own cookie, lasts an hour, requires the curator's live session and acting role, and is limited
//   to accounts ranked below the curator

import { APP_HOME_PATH } from '@app/property'
import type { ActRequest, ActResponse } from '@app/contract/api'
import { can, topRank } from '@app/contract/permissions'
import { auditStatement } from '../../db/audit.ts'
import { hmacSha256Hex } from '../../shared/hash.ts'
import { HttpError, json, readJsonBody, redirect, type Unchecked } from '../../http/envelope.ts'
import { verifyAccess } from '../../auth/access.ts'
import { ACT_COOKIE, actCookie, newSessionToken, SESSION_COOKIE } from '../../auth/cookies.ts'
import { getAccount, linkOf, rolesOf } from '../../db/accounts.ts'
import { findLiveSession, getPlayer, insertActingStatements, revokeSessionStatement } from '../../db/identity.ts'
import { LEGACY_PREFIX, type RouteContext, type Route } from '../../http/router.ts'
import { safeReturn } from '../../auth/oauth.ts'
import { cookieHash } from '../../auth/sessions.ts'
import { authorize, isLoopback, outranks, type Staff } from '../../auth/staff.ts'
import { textFromBase64Url, textToBase64Url } from '../../shared/codec.ts'
import { subjectOf, type Target } from '../../auth/acting.ts'

// the length of an acting session, without extension
const ACT_TTL_MS = 3_600_000
// the lifetime of the sealed address
const INTENT_TTL_MS = 5 * 60_000

interface Intent extends Target { by: string; ret: string; exp: number }

// the address part of an intent: its json, not secret, with an hmac under SESSION_KEY
async function signIntent(key: string, intent: Intent): Promise<string> {
  const body = textToBase64Url(JSON.stringify(intent))
  return `${body}.${await hmacSha256Hex(key, `act:${body}`)}`
}

async function readIntent(key: string, signed: string, now: number): Promise<Intent> {
  const [body, mac] = signed.split('.')
  if (!body || !mac || mac !== await hmacSha256Hex(key, `act:${body}`)) throw new HttpError('forbidden', "that link isn't valid")
  const intent = JSON.parse(textFromBase64Url(body)) as Intent
  if (!(intent.exp > now)) throw new HttpError('forbidden', 'that link expired, start again')
  return intent
}

// the account or uid in a request: a profile address (an account's current or earlier slug) or a uid, where a linked
// uid resolves to its account
async function targetOf(db: D1Database, body: Unchecked<ActRequest>, now: number): Promise<Target> {
  if (typeof body.uid === 'string') {
    if (!/^\d{9}$/.test(body.uid)) throw new HttpError('bad_request', 'a UID has 9 digits')
    if (!await getPlayer(db, body.uid)) throw new HttpError('not_found', 'no player with that UID')
    const link = await linkOf(db, body.uid)
    return link ? { accountId: link.account_id, uid: null } : { accountId: null, uid: body.uid }
  }
  if (typeof body.slug === 'string' && body.slug) {
    const owner = await db.prepare('SELECT account_id FROM account_slugs WHERE slug = ? AND (until IS NULL OR until > ?)')
      .bind(body.slug.toLowerCase(), now).first<{ account_id: string }>()
    if (!owner) throw new HttpError('not_found', 'no profile at that address')
    return { accountId: owner.account_id, uid: null }
  }
  throw new HttpError('bad_request', 'name a UID or a profile address')
}

// a curator can act only on accounts ranked below them, excluding their own
async function assertMayAct(db: D1Database, staff: Staff, target: Target): Promise<void> {
  if (!target.accountId) return
  if (target.accountId === staff.actorId) throw new HttpError('bad_request', "that's you")
  if (!await getAccount(db, target.accountId)) throw new HttpError('not_found', 'that account is gone')
  if (!outranks(staff, await rolesOf(db, target.accountId))) throw new HttpError('forbidden', 'that account is ranked at or above you')
}

// POST /staff/act { uid | slug, return }: returns the sealed address that starts acting when opened as a page
async function startActing(context: RouteContext): Promise<Response> {
  const { env, now } = context
  const staff = await authorize(context, 'accounts.act')
  // acting requires the curator's own session, which the tools and access alone lack
  if (staff.actorKind !== 'account') throw new HttpError('forbidden', 'act from your signed-in account')
  const body = await readJsonBody<ActRequest>(context.request)
  const target = await targetOf(env.DB, body, now)
  await assertMayAct(env.DB, staff, target)
  const intent: Intent = { by: staff.actorId, ...target, ret: safeReturn(typeof body.return === 'string' ? body.return : null), exp: now + INTENT_TTL_MS }
  // under /api/lb/admin, which Cloudflare Access guards
  const response: ActResponse = { go: `${LEGACY_PREFIX}/admin/act/${await signIntent(env.SESSION_KEY, intent)}` }
  return json(response)
}

const withResult = (path: string, result: string) => `${path}${path.includes('?') ? '&' : '?'}act=${result}`

// GET /admin/act/:intent, a page behind cloudflare access: checks the curator again, starts the acting session in its
// own cookie (ending an earlier one in this browser), and returns to the app with `act=on`, or `act=<code>` on a
// refusal
async function enterActing(context: RouteContext): Promise<Response> {
  const { env, now, request } = context
  const db = env.DB
  try {
    if (!isLoopback(context)) await verifyAccess(request, { team: env.ACCESS_TEAM_DOMAIN, audience: env.ACCESS_AUD })
    const intent = await readIntent(env.SESSION_KEY, context.params.intent, now)
    // the curator's own session in this browser, with a current acting role
    const staffToken = await cookieHash(context, SESSION_COOKIE)
    const own = staffToken ? await findLiveSession(db, staffToken, now) : null
    const roles = own?.account_id === intent.by && !own.stopped ? await rolesOf(db, intent.by) : []
    if (!staffToken || !can(roles, 'accounts.act')) throw new HttpError('forbidden', 'sign in as the curator who started this')
    const target: Target = { accountId: intent.accountId, uid: intent.uid }
    await assertMayAct(db, { actorKind: 'account', actorId: intent.by, roles, rank: topRank(roles) }, target)
    const previous = await cookieHash(context, ACT_COOKIE)
    const made = await newSessionToken(env.SESSION_KEY)
    await db.batch([
      ...(previous ? [revokeSessionStatement(db, previous, now)] : []),
      ...insertActingStatements(db, { tokenHash: made.tokenHash, accountId: target.accountId, uid: target.uid, actedBy: intent.by,
        staffToken, now, expiresAt: now + ACT_TTL_MS }),
      auditStatement(db, { actorKind: 'account', actorId: intent.by, action: 'account.act', ...subjectOf(target) }, now),
    ])
    return redirect(`${env.APP_ORIGIN}${withResult(intent.ret, 'on')}`, actCookie(made.token, ACT_TTL_MS / 1000))
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    return redirect(`${env.APP_ORIGIN}${withResult(APP_HOME_PATH, error.code)}`)
  }
}

export const routes: Route[] = [
  ['POST', '/admin/act', startActing],
  ['GET', '/admin/act/:intent', enterActing],
]
