/*
  Author: Runor Ewhro
  description: card routes: submitting links, batches and images, and a card's read and scoring status.
*/

// POST /cards (a link or card file name), POST /cards/batch (several under one bot check), POST /cards/image (closed
//   while CARD_UPLOADS_OPEN is off), GET /cards/:id
// an uploaded image with a kuro file name is submitted by that name; any other is stored as uploaded, and its build
//   is unverified (intake.ts)

import { CARD_UPLOADS_OPEN, MAX_CARDS_PER_SUBMIT, splitCardInputs, type SubmitCardRequest, type SubmitCardResult, type SubmitCardsRequest,
  type SubmitCardsResponse } from '@lb/contract/api'
import { limits, type ApiEnv } from '../../env.ts'
import { HttpError, clientIp, json, readJsonBody } from '../../http/envelope.ts'
import { rateLimit } from '../../http/rateLimit.ts'
import type { Route, RouteContext } from '../../http/router.ts'
import { requireTurnstile } from '../../http/turnstile.ts'
import { staffWith } from '../../auth/staff.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { findCard } from '../../shared/stubs.ts'
import { sendReads } from '../read/queue.ts'
import { acceptCard, readOwner, takeCard, takeImage } from './intake.ts'
import { cardStatus } from './status.ts'

// whether card images can be uploaded: the deployment's var, else the contract's setting
const uploadsOpen = (env: ApiEnv) => env.CARD_UPLOADS_OPEN === '1' || (env.CARD_UPLOADS_OPEN !== '0' && CARD_UPLOADS_OPEN)

// the bot check before a submission, skipped for staff who moderate cards; the submit limit applies to everyone
async function checkSubmitter(context: RouteContext, token: unknown, ip: string): Promise<void> {
  if (await staffWith(context, 'cards.moderate')) return
  await requireTurnstile(token, context.env.TURNSTILE_SECRET, ip)
}

async function submitCard(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  const body = await readJsonBody<Partial<SubmitCardRequest>>(request)
  await checkSubmitter(context, body.turnstileToken, ip)
  const response = await acceptCard(context, await takeCard(context, body.input), readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// POST /cards/image?name=<file name>: the image as the body and the bot check's token in x-turnstile-token (none for
// staff who moderate cards). anyone can upload a card for any uid, under the same limits as links
async function uploadCard(context: RouteContext): Promise<Response> {
  const { request, env } = context
  if (!uploadsOpen(env)) throw new HttpError('forbidden', 'card images are closed for now, send the link or file name')
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  const { cardMaxBytes } = limits(env)
  const tooLarge = () => new HttpError('too_large', `that image is over ${cardMaxBytes / 1024 / 1024} MB`)
  if (Number(request.headers.get('content-length') ?? 0) > cardMaxBytes) throw tooLarge()
  await checkSubmitter(context, request.headers.get('x-turnstile-token'), ip)
  const bytes = new Uint8Array(await request.arrayBuffer())
  if (bytes.length > cardMaxBytes) throw tooLarge()
  const taken = await takeImage(context, context.url.searchParams.get('name') ?? '', bytes)
  const response = await acceptCard(context, taken, readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// submits several cards under one bot check. each counts against the submit limit, cards past the limit return
// rate_limited, a refused card does not affect the rest, and results follow the request order
async function submitCards(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  const body = await readJsonBody<Partial<SubmitCardsRequest>>(request)
  const inputs = Array.isArray(body.inputs) ? splitCardInputs(body.inputs.filter((x): x is string => typeof x === 'string').join(' ')) : []
  if (!inputs.length) throw new HttpError('bad_link', 'no card links yet')
  if (inputs.length > MAX_CARDS_PER_SUBMIT) throw new HttpError('bad_request', `up to ${MAX_CARDS_PER_SUBMIT} cards at a time`)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  await checkSubmitter(context, body.turnstileToken, ip)
  const owner = readOwner(context)
  const results: SubmitCardResult[] = []
  const reads: ReadMessage[] = []
  let limited: HttpError | null = null
  for (const [index, input] of inputs.entries()) {
    try {
      if (limited) throw limited
      if (index > 0) await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
      results.push({ input, ok: true, card: await acceptCard(context, await takeCard(context, input), owner, reads) })
    } catch (error) {
      if (!(error instanceof HttpError)) {
        console.error('batch submit failed', error)
        results.push({ input, ok: false, error: { code: 'internal', message: "couldn't submit this card :(" } })
        continue
      }
      if (error.code === 'rate_limited') limited = error
      results.push({ input, ok: false, error: { code: error.code, message: error.message } })
    }
  }
  // upkeep queues a recorded card again when its send failed and it stays pending
  await sendReads(env, reads)
  const response: SubmitCardsResponse = { results }
  return json(response)
}

async function getCardStatus(context: RouteContext): Promise<Response> {
  const found = await findCard(context.env, context.params.id)
  if (!found) throw new HttpError('not_found', "couldn't find that card")
  return json(await cardStatus(context.env, found.card))
}

export const routes: Route[] = [
  ['POST', '/cards', submitCard],
  ['POST', '/cards/batch', submitCards],
  ['POST', '/cards/image', uploadCard],
  ['GET', '/cards/:id', getCardStatus],
]
