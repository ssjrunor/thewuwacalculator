/*
  Author: Runor Ewhro
  description: submission routes: submitting links, batches and images, and a submission's status.
*/

// POST /cards (a link or card file name), POST /cards/batch (several under one bot check), POST /cards/image (closed
//   while CARD_UPLOADS_OPEN is off), GET /cards/:id
// an uploaded image with a kuro file name is submitted by that name; any other is stored as uploaded, and its build
//   is unverified (intake.ts)

import { CARD_UPLOADS_OPEN, MAX_BUILDS_PER_SUBMIT, splitCardInputs, type SubmitBuildRequest, type SubmitBuildResult, type SubmitBuildsRequest,
  type SubmitBuildsResponse } from '@lb/contract/api'
import { limits, type ApiEnv } from '../../../env.ts'
import { HttpError, clientIp, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { rateLimit } from '../../../platform/http/rateLimit.ts'
import type { Route, RouteContext } from '../../../platform/http/router.ts'
import { requireTurnstile } from '../../../platform/http/turnstile.ts'
import { staffWith } from '../../../platform/auth/staff.ts'
import type { ReadMessage } from '../../shared/messages.ts'
import { findSubmission } from '../../shared/stubs.ts'
import { sendReads } from '../read/queue.ts'
import { acceptSubmission, readOwner, takeSubmission, takeImage } from './intake.ts'
import { submissionStatus } from './status.ts'

// whether card images can be uploaded: the deployment's var, else the contract's setting
const uploadsOpen = (env: ApiEnv) => env.CARD_UPLOADS_OPEN === '1' || (env.CARD_UPLOADS_OPEN !== '0' && CARD_UPLOADS_OPEN)

// the bot check before a submission, skipped for staff who moderate submissions; the submit limit applies to everyone
async function checkSubmitter(context: RouteContext, token: unknown, ip: string): Promise<void> {
  if (await staffWith(context, 'lb.cards.moderate')) return
  await requireTurnstile(token, context.env.TURNSTILE_SECRET, ip)
}

async function submitBuild(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  const body = await readJsonBody<SubmitBuildRequest>(request)
  await checkSubmitter(context, body.turnstileToken, ip)
  const response = await acceptSubmission(context, await takeSubmission(context, body.input), readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// POST /cards/image?name=<file name>: the image as the body and the bot check's token in x-turnstile-token (none for
// staff who moderate submissions). anyone can upload a card image for any uid, under the same limits as links
async function submitImage(context: RouteContext): Promise<Response> {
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
  const response = await acceptSubmission(context, taken, readOwner(context))
  return json(response, { status: response.duplicate ? 200 : 202 })
}

// submits several builds under one bot check. each counts against the submit limit, builds past the limit return
// rate_limited, a refused one does not affect the rest, and results follow the request order
async function submitBuilds(context: RouteContext): Promise<Response> {
  const { request, env } = context
  const ip = clientIp(request)
  const body = await readJsonBody<SubmitBuildsRequest>(request)
  const inputs = Array.isArray(body.inputs) ? splitCardInputs(body.inputs.filter((x): x is string => typeof x === 'string').join(' ')) : []
  if (!inputs.length) throw new HttpError('bad_link', 'no card links yet')
  if (inputs.length > MAX_BUILDS_PER_SUBMIT) throw new HttpError('bad_request', `up to ${MAX_BUILDS_PER_SUBMIT} cards at a time`)
  await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
  await checkSubmitter(context, body.turnstileToken, ip)
  const owner = readOwner(context)
  const results: SubmitBuildResult[] = []
  const reads: ReadMessage[] = []
  let limited: HttpError | null = null
  for (const [index, input] of inputs.entries()) {
    try {
      if (limited) throw limited
      if (index > 0) await rateLimit(env.SUBMIT_LIMIT, `submit:${ip}`)
      results.push({ input, ok: true, card: await acceptSubmission(context, await takeSubmission(context, input), owner, reads) })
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
  // upkeep queues a recorded submission again when its send failed and it stays pending
  await sendReads(env, reads)
  const response: SubmitBuildsResponse = { results }
  return json(response)
}

async function getSubmissionStatus(context: RouteContext): Promise<Response> {
  const found = await findSubmission(context.env, context.params.id)
  if (!found) throw new HttpError('not_found', "couldn't find that card")
  return json(await submissionStatus(context.env, found.card))
}

export const routes: Route[] = [
  ['POST', '/cards', submitBuild],
  ['POST', '/cards/batch', submitBuilds],
  ['POST', '/cards/image', submitImage],
  ['GET', '/cards/:id', getSubmissionStatus],
]
