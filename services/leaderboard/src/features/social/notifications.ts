/*
  Author: Runor Ewhro
  description: the signed-in account's inbox: scored builds, lost #1 places, moved uids and moderation outcomes,
               newest first, marked read singly or all at once.
*/

import type { NotificationItem, NotificationsResponse } from '@lb/contract/api'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { markReadStatement, notificationsOf, unreadCount, type NotificationRow } from '../../db/notifications.ts'
import { toRef } from '../../db/social.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { formsOf } from '../people/crossBoard.ts'
import { requireAccount } from '../../auth/sessions.ts'

const PAGE = 50

// a page cursor: `<created_at>.<id>`
const cursorOf = (row: { created_at: number; id: string }) => `${row.created_at}.${row.id}`
function parseCursor(value: string | null): { at: number; id: string } | null {
  if (!value) return null
  const dot = value.indexOf('.')
  const at = Number(value.slice(0, dot))
  if (dot < 1 || !Number.isSafeInteger(at)) throw new HttpError('bad_request', 'that page of results looks off')
  return { at, id: value.slice(dot + 1) }
}

const item = (row: NotificationRow, form: (id: string) => string | null): NotificationItem => ({
  id: row.id, kind: row.kind, at: row.created_at, read: row.read_at != null, count: row.count, buildId: row.build_id,
  resonatorId: row.resonator_id, formId: row.build_id ? form(row.build_id) : null, actor: row.ref_uid ? toRef(row) : null, data: row.data ? JSON.parse(row.data) : null,
})

// GET /notifications?before=
async function listNotifications(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context, { stopped: true })
  const db = context.env.LB
  const [rows, unread] = await Promise.all([notificationsOf(db, session.accountId, parseCursor(context.url.searchParams.get('before')), PAGE),
    unreadCount(db, session.accountId)])
  const form = await formsOf(context.env, rows.flatMap((row) => row.build_id ? [row.build_id] : []))
  const body: NotificationsResponse = { notifications: rows.map((row) => item(row, form)), unread, next: rows.length === PAGE ? cursorOf(rows.at(-1)!) : null }
  return json(body)
}

// POST /notifications/read { ids? }: the given ones, or all
async function readNotifications(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context, { stopped: true })
  const { ids } = await readJsonBody<{ ids?: unknown }>(context.request)
  if (ids !== undefined && !(Array.isArray(ids) && ids.length <= 200 && ids.every((id) => typeof id === 'string'))) {
    throw new HttpError('bad_request', "couldn't mark those as read")
  }
  await markReadStatement(context.env.LB, session.accountId, (ids as string[] | undefined) ?? null, context.now).run()
  return json({ unread: await unreadCount(context.env.LB, session.accountId) })
}

export const routes: Route[] = [
  ['GET', '/notifications', listNotifications],
  ['POST', '/notifications/read', readNotifications],
]
