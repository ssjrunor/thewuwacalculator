/*
  Author: Runor Ewhro
  description: the leaderboard's proof of a uid: a fresh card. reading one claims its uid for the browser, or links it
               to the signed-in account (platform/auth/claims.ts).
*/

import type { CardLoginRequest } from '@lb/contract/api'
import { HttpError, clientIp, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { sessionCookie, SESSION_COOKIE_MAX_AGE_S } from '../../../platform/auth/cookies.ts'
import { requireTurnstile } from '../../../platform/http/turnstile.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { claimUid } from '../../../platform/auth/claims.ts'
import { optionalSession } from '../../../platform/auth/sessions.ts'
import { refuseWhileActing } from '../../../platform/auth/acting.ts'
import { rateLimit } from '../../../platform/http/rateLimit.ts'
import { meFor } from '../../../platform/features/account/routes.ts'
import { browserReader } from '../../clients/reader.ts'
import { ingestSubmission } from '../read/ingest.ts'
import { takeSubmission } from '../submissions/intake.ts'

async function cardLogin(context: RouteContext): Promise<Response> {
  const { request, env, now } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `login:${ip}`)
  const body = await readJsonBody<CardLoginRequest>(request)
  refuseWhileActing(await optionalSession(context))
  await requireTurnstile(body.turnstileToken, env.TURNSTILE_SECRET, ip)
  // refuse a stale card before storage, because only a fresh card proves the uid's owner
  const { card } = await takeSubmission(context, body.input, { mustBeFresh: true })
  if (card.status === 'blocked') throw new HttpError('blocked', 'this card is blocked')
  // read the card inline, because the claim needs its uid
  const reader = context.services.reader ?? browserReader(env.BROWSER, env.READER_URL, env.READ_MODE)
  const outcome = await ingestSubmission(env, card.id, { reader, freshLogin: true, now })
    .finally(() => reader.release?.())
  if (outcome.kind === 'skipped') throw new HttpError('internal', "couldn't read the card just now")
  if (outcome.kind === 'rejected' && outcome.reason === 'suspended') throw new HttpError('suspended', 'this UID is suspended')
  if (outcome.kind === 'rejected') {
    throw new HttpError(outcome.reason, outcome.reason === 'uid_unreadable' ? "couldn't read the UID"
      : "couldn't read enough of this card")
  }
  const uid = outcome.read.uid!
  const session = await optionalSession(context)
  refuseWhileActing(session)
  const claimed = await claimUid(context, session, { uid, cardId: card.id, name: outcome.read.snapshot?.name ?? null,
    drawnAt: card.kuro_last_modified })
  const me = await meFor(env.DB, { tokenHash: claimed.tokenHash, accountId: session?.accountId ?? null, expiresAt: claimed.expiresAt }, now)
  return json(me, claimed.token ? { headers: { 'set-cookie': sessionCookie(claimed.token, SESSION_COOKIE_MAX_AGE_S) } } : {})
}

export const routes: Route[] = [
  ['POST', '/auth/card', cardLogin],
]
