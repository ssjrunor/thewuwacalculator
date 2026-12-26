/*
  Author: Runor Ewhro
  description: the service's state for the app (GET /status) and the uptime monitor (GET /readyz), and the staff route
               that announces, starts, updates and ends maintenance and incidents (POST /admin/status).
*/

import { SERVICE_PARTS, type ServiceMode, type ServiceNotice, type ServicePart } from '@app/contract/api'
import { authorize, staffAudit } from '../../auth/staff.ts'
import { HttpError, json, readJsonBody, type Unchecked } from '../../http/envelope.ts'
import type { Route, RouteContext } from '../../http/router.ts'
import { activeNotices, freshServiceRecord, serviceRecord, publicStatusOf, type ServiceRecord, statusOf, storeServiceRecord, upcomingNotice } from '../../shared/status.ts'
import { readiness } from './ready.ts'
import { DAY_MS } from '../../shared/time.ts'

const MAX_MESSAGE = 300
const MODES: readonly ServiceMode[] = ['open', 'read_only', 'closed']

// edge seconds of the public state; the app asks each minute
const STATUS_CACHE_S = 10

export interface StatusChange {
  action: 'announce' | 'start' | 'update' | 'end' | 'freeze' | 'unfreeze'
  kind?: ServiceNotice['kind']
  mode?: ServiceMode
  message?: string
  startsAt?: number
  endsAt?: number | null
  // the parts a new notice covers (announce, start); without parts, the whole app
  parts?: ServicePart[]
}

async function getStatus({ env, now }: RouteContext): Promise<Response> {
  return json(publicStatusOf(await serviceRecord(env, now), now), { cacheSeconds: STATUS_CACHE_S })
}

// 503 when a part is down, and 200 during planned maintenance, so the monitor does not alert
async function getReady({ env, now }: RouteContext): Promise<Response> {
  const [notice] = activeNotices(await serviceRecord(env, now), now)
  const planned = notice?.kind === 'maintenance'
  const { ok, checks } = await readiness(env, now)
  return json({ ok, maintenance: planned, checks }, { status: ok || planned ? 200 : 503 })
}

async function getAdminStatus(context: RouteContext): Promise<Response> {
  await authorize(context, 'health.read')
  const record = await serviceRecord(context.env, context.now)
  return json({ ...statusOf(record, context.now), freeze: record.freeze })
}

const bad = (message: string) => new HttpError('bad_request', message)

const ACTIONS: readonly StatusChange['action'][] = ['announce', 'start', 'update', 'end', 'freeze', 'unfreeze']

// a staff request as a change: its action is checked here, and every other field where changed() reads it (messageOf,
// timeOf, partsOf, modeOf, and comparisons)
function asStatusChange(body: Unchecked<StatusChange>): StatusChange {
  if (!ACTIONS.includes(body.action as StatusChange['action'])) throw bad('unknown action')
  return body as StatusChange
}

function messageOf(change: StatusChange): string {
  const message = typeof change.message === 'string' ? change.message.trim() : ''
  if (!message || message.length > MAX_MESSAGE) throw bad(`a message of 1 to ${MAX_MESSAGE} characters is required`)
  return message
}

// a time within a year of now, or null
function timeOf(value: unknown, now: number): number | null {
  if (value == null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value - now) > 365 * DAY_MS) throw bad('that time is not readable')
  return Math.trunc(value)
}

// the parts a new notice covers, none for the whole app
function partsOf(change: StatusChange): { parts?: ServicePart[] } {
  if (change.parts == null) return {}
  if (!Array.isArray(change.parts) || change.parts.some((part) => !SERVICE_PARTS.includes(part))) throw bad(`parts are ${SERVICE_PARTS.join(', ')}`)
  return change.parts.length ? { parts: [...new Set(change.parts)] } : {}
}

function modeOf(change: StatusChange): ServiceMode {
  const mode = change.mode ?? 'read_only'
  if (!MODES.includes(mode)) throw bad('mode is open, read_only or closed')
  return mode
}

// the state after a change, with the notice it changed
export function changed(record: ServiceRecord, change: StatusChange, now: number): { record: ServiceRecord; notice: ServiceNotice | null } {
  const [active] = activeNotices(record, now)
  const upcoming = upcomingNotice(record, now)
  const swap = (next: ServiceNotice) => ({ record: { ...record, notices: record.notices.map((notice) => notice.id === next.id ? next : notice) }, notice: next })
  const add = (next: ServiceNotice) => ({ record: { ...record, notices: [next, ...record.notices] }, notice: next })
  const endOf = (startsAt: number) => {
    const endsAt = timeOf(change.endsAt, now)
    if (endsAt != null && endsAt <= startsAt) throw bad('it ends before it starts')
    return endsAt
  }
  switch (change.action) {
    case 'announce': {
      const startsAt = timeOf(change.startsAt, now)
      if (startsAt == null || startsAt <= now) throw bad('an announcement starts in the future')
      if (upcoming) throw bad('other work is already announced; end it first')
      return add({ id: crypto.randomUUID(), kind: 'maintenance', mode: modeOf(change), message: messageOf(change), startsAt,
        endsAt: endOf(startsAt), updates: [], resolvedAt: null, ...partsOf(change) })
    }
    case 'start': {
      if (active) throw bad('a notice is already in effect; update or end it')
      // announced work starts now with its announcement's settings, except the fields sent
      if (upcoming && change.kind !== 'incident') {
        const length = upcoming.endsAt == null ? null : upcoming.endsAt - upcoming.startsAt
        return swap({ ...upcoming, startsAt: now, mode: change.mode == null ? upcoming.mode : modeOf(change),
          message: change.message == null ? upcoming.message : messageOf(change),
          endsAt: change.endsAt !== undefined ? endOf(now) : length == null ? null : now + length,
          parts: change.parts !== undefined ? partsOf(change).parts : upcoming.parts })
      }
      return add({ id: crypto.randomUUID(), kind: change.kind === 'incident' ? 'incident' : 'maintenance', mode: modeOf(change),
        message: messageOf(change), startsAt: now, endsAt: endOf(now), updates: [], resolvedAt: null, ...partsOf(change) })
    }
    case 'update': {
      const notice = active ?? upcoming
      if (!notice) throw bad('there is no notice to update')
      return swap({ ...notice, mode: change.mode == null ? notice.mode : modeOf(change),
        endsAt: change.endsAt !== undefined ? endOf(notice.startsAt) : notice.endsAt,
        updates: [...notice.updates, { at: now, message: messageOf(change) }] })
    }
    case 'end': {
      const notice = active ?? upcoming
      if (!notice) throw bad('there is no notice to end')
      const next = swap({ ...notice, resolvedAt: now,
        updates: change.message ? [...notice.updates, { at: now, message: messageOf(change) }] : notice.updates })
      return { ...next, record: { ...next.record, freeze: false } }
    }
    case 'freeze':
      if (!active || active.mode === 'open') throw bad('freeze only while the service is read-only or closed')
      return { record: { ...record, freeze: true }, notice: null }
    case 'unfreeze':
      return { record: { ...record, freeze: false }, notice: null }
    default:
      throw bad('unknown action')
  }
}

// a rollout's notice starts and ends with its rollout (leaderboard/features/rulesets/governor), so staff end or start
// it with the rollout's background and abort routes; updates are accepted
function refuseRolloutNotice(record: ServiceRecord, change: StatusChange, now: number): void {
  if (change.action !== 'end' && change.action !== 'start') return
  const [active] = activeNotices(record, now)
  const notice = change.action === 'end' ? active ?? upcomingNotice(record, now) : active ? null : upcomingNotice(record, now)
  if (notice?.rollout && change.kind !== 'incident') {
    throw bad(`this notice belongs to the rollout of ${notice.rollout.id}: use lb rollout background ${notice.rollout.id} or lb rollout abort ${notice.rollout.id}`)
  }
}

async function changeStatus(context: RouteContext): Promise<Response> {
  const staff = await authorize(context, 'service.manage')
  const body = await readJsonBody<StatusChange>(context.request)
  const { env, now } = context
  if (!env.STATUS) throw new HttpError('not_ready', 'the STATUS kv namespace is not bound')
  const change = asStatusChange(body)
  const current = await freshServiceRecord(env)
  refuseRolloutNotice(current, change, now)
  const next = changed(current, change, now)
  const record = await storeServiceRecord(env, next.record, now)
  // a change still applies when D1 is the part that is down
  const audited = await staffAudit(context, staff, { action: `service.${change.action}`, subjectKind: 'service', subjectId: next.notice?.id ?? 'service',
    data: { mode: next.notice?.mode, message: change.message, freeze: record.freeze } }).run().then(() => true, (error: unknown) => {
    console.error('service change not audited', change.action, error)
    return false
  })
  return json({ ...statusOf(record, now), freeze: record.freeze, audited })
}

export const routes: Route[] = [
  ['GET', '/status', getStatus],
  ['GET', '/readyz', getReady],
  ['GET', '/admin/status', getAdminStatus],
  ['POST', '/admin/status', changeStatus],
]
