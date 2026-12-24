/*
  Author: Runor Ewhro
  description: loads a copy of another deployment's leaderboard (scripts/leaderboard/tools/transfer.mjs): boards and
               registry shards a part at a time (leaderboard/shared/load.ts), and stored objects.
*/

// the routes require an admin and the TRANSFER_OPEN var set to "1"; a board or shard with existing builds or cards is
//   replaced only when the part requests it
// GET /admin/transfer, POST /admin/transfer/boards/:name, POST /admin/transfer/registry/:name, PUT
//   /admin/transfer/objects/:bucket?key=<key>

import { HttpError, json } from '../../../platform/http/envelope.ts'
import { REGISTRY_SHARDS } from '../../../platform/shared/ids.ts'
import { sha256Hex } from '../../../platform/shared/hash.ts'
import type { LoadPart } from '../../shared/load.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { authorize, staffAudit } from '../../../platform/auth/staff.ts'
import { boardOf, shardStub } from '../../shared/stubs.ts'

// the longest json of a part; the tool sends parts of about 2 MB
const PART_MAX = 32 << 20

async function transferGate(context: RouteContext) {
  if (context.env.TRANSFER_OPEN !== '1') throw new HttpError('not_found', 'no such route')
  return authorize(context, 'roles.assign')
}

async function partOf(context: RouteContext): Promise<LoadPart> {
  const text = await context.request.text()
  if (text.length > PART_MAX) throw new HttpError('bad_request', 'this part is too large', { status: 413 })
  const part = JSON.parse(text) as LoadPart
  if (!part || !['begin', 'rows', 'sequence', 'end'].includes(part.step)) throw new HttpError('bad_request', 'a part is begin, rows, sequence or end')
  return part
}

async function loaded(context: RouteContext, name: string, part: LoadPart, load: () => Promise<number>): Promise<Response> {
  const who = await transferGate(context)
  try {
    const rows = await load()
    if (part.step === 'begin') await staffAudit(context, who, { action: 'transfer.load', subjectKind: 'transfer', subjectId: name }).run()
    return json({ rows })
  } catch (error) {
    throw new HttpError('bad_request', error instanceof Error ? error.message : String(error))
  }
}

// GET /admin/transfer: the LINK_HASH_KEY's fingerprint, which must match the copied deployment's for its card ids to
// resolve
async function transferStatus(context: RouteContext): Promise<Response> {
  await transferGate(context)
  return json({ linkKey: (await sha256Hex(new TextEncoder().encode(context.env.LINK_HASH_KEY))).slice(0, 12) })
}

// POST /admin/transfer/boards/:name, where the name is a resonator id
async function loadBoard(context: RouteContext): Promise<Response> {
  await transferGate(context)
  const resonator = Number(context.params.name)
  if (!/^\d{4}$/.test(context.params.name)) throw new HttpError('bad_request', 'a board is named by its resonator id')
  const part = await partOf(context)
  return loaded(context, `board:${resonator}`, part, () => boardOf(context.env, resonator).loadPart(resonator, part))
}

// POST /admin/transfer/registry/:name, where the name is a shard number
async function loadRegistry(context: RouteContext): Promise<Response> {
  await transferGate(context)
  const shard = Number(context.params.name)
  if (!Number.isInteger(shard) || shard < 0 || shard >= REGISTRY_SHARDS) throw new HttpError('bad_request', 'a registry shard is a number below 16')
  const part = await partOf(context)
  return loaded(context, `registry:${shard}`, part, () => shardStub(context.env, shard).loadPart(shard, part))
}

// PUT /admin/transfer/objects/:bucket?key=: stores the body as the object, with the content-type header and the
// custom metadata in x-lb-meta (json)
async function putObject(context: RouteContext): Promise<Response> {
  await transferGate(context)
  const { env, request, params, url } = context
  const bucket = params.bucket === 'cards' ? env.CARDS : params.bucket === 'data' ? env.LB_DATA : null
  const key = url.searchParams.get('key') ?? ''
  if (!bucket || !key || key.startsWith('/') || key.includes('..')) throw new HttpError('bad_request', 'a bucket is cards or data, with a key')
  const meta = request.headers.get('x-lb-meta')
  await bucket.put(key, await request.arrayBuffer(), {
    httpMetadata: request.headers.get('content-type') ? { contentType: request.headers.get('content-type')! } : undefined,
    customMetadata: meta ? JSON.parse(meta) as Record<string, string> : undefined,
  })
  return json({ ok: true })
}

export const routes: Route[] = [
  ['GET', '/admin/transfer', transferStatus],
  ['POST', '/admin/transfer/boards/:name', loadBoard],
  ['POST', '/admin/transfer/registry/:name', loadRegistry],
  ['PUT', '/admin/transfer/objects/:bucket', putObject],
]
