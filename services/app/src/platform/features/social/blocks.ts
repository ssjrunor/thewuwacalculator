/*
  Author: Runor Ewhro
  description: account blocks: an account blocks the person behind a uid or a build, by account, so a uid without an
               account cannot be blocked.
*/

import type { BlocksResponse } from '@app/contract/api'
import { HttpError, json } from '../../http/envelope.ts'
import { linkOf } from '../../db/accounts.ts'
import { BLOCK_CAP, blockCount, blockRows, blockStatement, playerByRef, uidForRemoval, unblockStatement } from '../../db/people.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { requireAccount } from '../../auth/sessions.ts'
import { accountRefs } from '../account/people.ts'

async function blockList(db: D1Database, accountId: string): Promise<BlocksResponse> {
  const rows = await blockRows(db, accountId)
  const refOf = await accountRefs(db, rows.map((row) => row.blocked_account))
  return { players: rows.map((row) => ({ id: row.id, ...refOf(row.blocked_account), at: row.created_at })) }
}

// the account behind a ref to a uid or a build; lifting a block accepts any build
async function accountOfRef(db: D1Database, ref: string): Promise<string | null> {
  const uid = await uidForRemoval(db, ref)
  return uid ? (await linkOf(db, uid))?.account_id ?? null : null
}

// GET /blocks
async function listBlocks(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  return json(await blockList(context.env.DB, session.accountId))
}

// PUT /blocks/:ref: blocks the person behind a listed player's uid or build; a uid without an account cannot be
// blocked
async function blockPlayer(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const { ref } = context.params
  const player = await playerByRef(db, ref)
  const target = player ? (await linkOf(db, player.uid))?.account_id ?? null : null
  if (!player && !target) throw new HttpError('not_found', "couldn't find that player")
  if (!target) throw new HttpError('bad_request', "this player has no account, so there's nothing to block")
  if (target === session.accountId) throw new HttpError('bad_request', "that's you (^_^;)")
  if (await blockCount(db, session.accountId) >= BLOCK_CAP) throw new HttpError('bad_request', `your blocked list is full (${BLOCK_CAP})`)
  await blockStatement(db, session.accountId, target, context.now).run()
  return json(await blockList(db, session.accountId))
}

// DELETE /blocks/:ref: lifts a block by its id (from GET /blocks) or by a ref to the person
async function unblockPlayer(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const db = context.env.DB
  const { ref } = context.params
  await unblockStatement(db, session.accountId, ref, await accountOfRef(db, ref)).run()
  return json(await blockList(db, session.accountId))
}

export const routes: Route[] = [
  ['GET', '/blocks', listBlocks],
  ['PUT', '/blocks/:ref', blockPlayer],
  ['DELETE', '/blocks/:ref', unblockPlayer],
]
