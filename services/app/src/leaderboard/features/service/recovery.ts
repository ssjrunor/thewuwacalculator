/*
  Author: Runor Ewhro
  description: staff routes for recovery: returning one board or registry shard to an earlier time, and copying every
               object to the backup bucket now.
*/

import { authorize, staffAudit } from '../../../platform/auth/staff.ts'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import type { Route, RouteContext } from '../../../platform/http/router.ts'
import { clearBoardStatements } from '../../db/projections.ts'
import { REGISTRY_SHARDS, uidToText } from '../../../platform/shared/ids.ts'
import type { RestoreTarget } from '../../shared/restore.ts'
import { serviceRecord } from '../../../platform/shared/status.ts'
import { boardOf, shardStub } from '../../shared/stubs.ts'
import { playersFacts } from '../people/players.ts'
import { backUpObjects } from '../upkeep/backups.ts'

// point-in-time recovery's window
const WINDOW_MS = 30 * 86_400_000
// players whose settings are read from D1 and sent to a restored board in one call
const PLAYERS = 1_000

async function restoreTarget(context: RouteContext): Promise<RestoreTarget> {
  const body = await readJsonBody(context.request)
  if (typeof body.bookmark === 'string' && /^[0-9a-f-]{10,200}$/i.test(body.bookmark)) return { bookmark: body.bookmark }
  if (typeof body.at !== 'number' || body.at >= context.now || body.at < context.now - WINDOW_MS) {
    throw new HttpError('bad_request', 'a restore takes a time in the last 30 days, or a bookmark')
  }
  return { at: Math.trunc(body.at) }
}

// D1 deletes its rows of a restored board, the board reads its players' current settings (a uid hidden since the
// restored time stays hidden), and then sends D1 its own rows once the service is unfrozen
async function resume(env: RouteContext['env'], resonator: number, next: number): Promise<void> {
  const uids = await boardOf(env, resonator).restored(resonator, next)
  for (let from = 0; from < uids.length; from += PLAYERS) {
    const facts = await playersFacts(env.DB, uids.slice(from, from + PLAYERS).map(uidToText))
    if (facts.length) await boardOf(env, resonator).syncPlayers(resonator, facts)
  }
  await env.DB.batch(clearBoardStatements(env.DB, String(resonator)))
}

// POST /admin/recovery/:kind/:name { at } or { bookmark }, where kind is boards (a resonator id) or cards (a registry shard
// number): restores the object and returns the bookmark that undoes it. only while the service is frozen, because a
// queued message or an alarm would write to the restored object
async function restore(context: RouteContext): Promise<Response> {
  const staff = await authorize(context, 'service.manage')
  const { env, params, now } = context
  if (!(await serviceRecord(env, now)).freeze) throw new HttpError('bad_request', 'freeze the service before a restore')
  const id = Number(params.name)
  const board = params.kind === 'boards' && /^\d{4}$/.test(params.name)
  if (!board && !(params.kind === 'cards' && /^\d{1,2}$/.test(params.name) && id < REGISTRY_SHARDS)) {
    throw new HttpError('bad_request', 'a restore names boards/<resonator> or cards/<shard>')
  }
  const target = await restoreTarget(context)
  const stub = () => board ? boardOf(env, id) : shardStub(env, id)
  const { undo, next } = await stub().restoreTo(id, target)
  // the bookmark is logged before the restart, so the undo is known even if the rest fails
  console.log('restoring', params.kind, id, JSON.stringify(target), 'undo', undo, 'next', next)
  // the restart ends the object and with it this call
  await stub().restart(id).catch(() => undefined)
  const audit = staffAudit(context, staff, { action: 'service.restore', subjectKind: 'service', subjectId: `${params.kind}/${id}`, data: { target, undo } })
  // the undo is returned even when a later step fails; with `synced` false the restore is undone and run again before
  // the service opens
  const synced = await (async () => {
    if (board) await resume(env, id, next)
    else await shardStub(env, id).resumeAt(id, next)
    await audit.run()
    return true
  })().catch((error: unknown) => { console.error('restore not finished', error); return false })
  return json({ ok: synced, undo, synced })
}

// POST /admin/recovery/backup
async function backUpNow(context: RouteContext): Promise<Response> {
  await authorize(context, 'service.manage')
  if (!context.env.BACKUPS) throw new HttpError('not_ready', 'the BACKUPS bucket is not bound')
  return json(await backUpObjects(context.env, context.now))
}

export const routes: Route[] = [
  ['POST', '/admin/recovery/backup', backUpNow],
  ['POST', '/admin/recovery/:kind/:name', restore],
]
