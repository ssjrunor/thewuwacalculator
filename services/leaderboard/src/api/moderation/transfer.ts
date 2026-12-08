/*
  Author: Runor Ewhro
  description: loads a copy of another deployment's leaderboard into this one
               (scripts/leaderboard/tools/transfer.mjs): each board and registry shard a part at a time
               (board/load.ts), and each stored object. the routes answer only while the TRANSFER_OPEN var is "1", and
               only for an admin; a board or shard that already contains builds or cards is replaced only when the
               part asks to. routes: GET /admin/transfer, POST /admin/transfer/boards/:name, POST
               /admin/transfer/registry/:name, PUT /admin/transfer/objects/:bucket?key=<key>.
*/

import { HttpError, json } from '../../lib/http.ts'
import { CARD_SHARDS } from '../../lib/ids.ts'
import { sha256Hex } from '../../lib/hash.ts'
import type { LoadPart } from '../../board/load.ts'
import type { RouteContext } from '../router.ts'
import { authorize, staffAudit } from '../auth/staff.ts'
import { boardOf, shardStub } from '../stubs.ts'

// a part's json, at most this long; the tool sends parts of about 2 MB
const PART_MAX = 32 << 20

async function gate(context: RouteContext) {
  if (context.env.TRANSFER_OPEN !== '1') throw new HttpError('not_found', 'no such route')
  return authorize(context, 'roles.assign')
}

async function partOf(context: RouteContext): Promise<LoadPart> {
  const text = await context.request.text()
  if (text.length > PART_MAX) throw new HttpError('bad_request', 'this part is too large', 413)
  const part = JSON.parse(text) as LoadPart
  if (!part || !['begin', 'rows', 'sequence', 'end'].includes(part.step)) throw new HttpError('bad_request', 'a part is begin, rows, sequence or end')
  return part
}

async function loaded(context: RouteContext, name: string, part: LoadPart, load: () => Promise<number>): Promise<Response> {
  const who = await gate(context)
  try {
    const rows = await load()
    if (part.step === 'begin') await staffAudit(context, who, { action: 'transfer.load', subjectKind: 'transfer', subjectId: name }).run()
    return json({ rows })
  } catch (error) {
    throw new HttpError('bad_request', error instanceof Error ? error.message : String(error))
  }
}

// GET /admin/transfer: the LINK_HASH_KEY's fingerprint; the copy's card ids are found only when it matches the copy's
export async function transferStatus(context: RouteContext): Promise<Response> {
  await gate(context)
  return json({ linkKey: (await sha256Hex(new TextEncoder().encode(context.env.LINK_HASH_KEY))).slice(0, 12) })
}

// POST /admin/transfer/boards/:name, the name a resonator id
export async function loadBoard(context: RouteContext): Promise<Response> {
  await gate(context)
  const resonator = Number(context.params.name)
  if (!/^\d{4}$/.test(context.params.name)) throw new HttpError('bad_request', 'a board is named by its resonator id')
  const part = await partOf(context)
  return loaded(context, `board:${resonator}`, part, () => boardOf(context.env, resonator).loadPart(resonator, part))
}

// POST /admin/transfer/registry/:name, the name a shard number
export async function loadRegistry(context: RouteContext): Promise<Response> {
  await gate(context)
  const shard = Number(context.params.name)
  if (!Number.isInteger(shard) || shard < 0 || shard >= CARD_SHARDS) throw new HttpError('bad_request', 'a registry shard is a number below 16')
  const part = await partOf(context)
  return loaded(context, `registry:${shard}`, part, () => shardStub(context.env, shard).loadPart(shard, part))
}

// PUT /admin/transfer/objects/:bucket?key=: the body stored as the object, with the content-type header and the
// custom metadata in x-lb-meta (json)
export async function putObject(context: RouteContext): Promise<Response> {
  await gate(context)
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
