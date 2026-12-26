/*
  Author: Runor Ewhro
  description: the service's state in the STATUS kv namespace, apart from D1 so it works while D1 is down: the notices of
               planned work and incidents, the mode they set, and the freeze of background work.
*/

// a notice starts by the clock, so every region switches at the same time although kv takes about a minute to spread,
//   and it ends only when staff end it
// without a readable state the service is open

import { noticeCovers, type ServiceMode, type ServiceNotice, type ServicePart, type ServiceStatus } from '@app/contract/api'
import type { StatusBindings } from '../../env.ts'

const KEY = 'service'
// how long an isolate reuses the state, after which it reads kv, whose own edge copy lasts KV_CACHE_S
const HELD_MS = 10_000
const KV_CACHE_S = 30
// ended notices stored, for staff (GET /admin/status)
const NOTICES_STORED = 50

export interface ServiceRecord {
  // newest first
  notices: ServiceNotice[]
  // background work is paused: board alarms, crons and (paused by the staff tool) the queues
  freeze: boolean
}

const EMPTY: ServiceRecord = { notices: [], freeze: false }

const held = new WeakMap<KVNamespace, { at: number; record: ServiceRecord }>()

// the stored state, reused for HELD_MS; when kv fails, the last state read in this isolate
export async function serviceRecord(env: StatusBindings, now: number): Promise<ServiceRecord> {
  if (!env.STATUS) return EMPTY
  const known = held.get(env.STATUS)
  if (known && now >= known.at && now - known.at < HELD_MS) return known.record
  let record = known?.record ?? EMPTY
  try {
    record = await env.STATUS.get<ServiceRecord>(KEY, { type: 'json', cacheTtl: KV_CACHE_S }) ?? EMPTY
  } catch (error) {
    console.error('service state not read', error)
  }
  held.set(env.STATUS, { at: now, record })
  return record
}

// the stored state read from kv now, past the isolate's and the edge's copies, for a change made from it (staff, the
// rollout governor); throws when kv cannot be read, so a change starts only from a read state
export async function freshServiceRecord(env: StatusBindings): Promise<ServiceRecord> {
  if (!env.STATUS) return EMPTY
  return await env.STATUS.get<ServiceRecord>(KEY, { type: 'json' }) ?? EMPTY
}

// stores a new state, with at most NOTICES_STORED notices
export async function storeServiceRecord(env: StatusBindings, record: ServiceRecord, now: number): Promise<ServiceRecord> {
  if (!env.STATUS) throw new Error('the STATUS kv namespace is not bound')
  const next = { ...record, notices: record.notices.slice(0, NOTICES_STORED) }
  await env.STATUS.put(KEY, JSON.stringify(next))
  held.set(env.STATUS, { at: now, record: next })
  return next
}

const STRICTNESS: Record<ServiceMode, number> = { open: 0, read_only: 1, closed: 2 }

// the notices in effect at `now`, strictest mode first; with a part (null: the app's own routes), those covering it
export const activeNotices = (record: ServiceRecord, now: number, part?: ServicePart | null): ServiceNotice[] =>
  record.notices.filter((notice) => notice.resolvedAt == null && notice.startsAt <= now && (part === undefined || noticeCovers(notice, part)))
    .sort((a, b) => STRICTNESS[b.mode] - STRICTNESS[a.mode])

// the next notice that has not started
export const upcomingNotice = (record: ServiceRecord, now: number): ServiceNotice | null =>
  record.notices.filter((notice) => notice.resolvedAt == null && notice.startsAt > now).sort((a, b) => a.startsAt - b.startsAt)[0] ?? null

// the status with the rollout progress staff see (GET /admin/status)
export function statusOf(record: ServiceRecord, now: number): ServiceStatus {
  const [notice = null] = activeNotices(record, now)
  return { mode: notice?.mode ?? 'open', notice, upcoming: upcomingNotice(record, now),
    past: record.notices.filter((entry) => entry.resolvedAt != null) }
}

// a notice as players see it: a rollout is staff work, so its progress stays off the public status
const publicNotice = <T extends ServiceNotice | null>(notice: T): T => {
  if (!notice?.rollout) return notice
  const rest: ServiceNotice = { ...notice }
  delete rest.rollout
  return rest as T
}

// the public status (GET /status), with only the latest ended notice: the app reads no further back
export function publicStatusOf(record: ServiceRecord, now: number): ServiceStatus {
  const status = statusOf(record, now)
  return { ...status, notice: publicNotice(status.notice), upcoming: publicNotice(status.upcoming), past: status.past.slice(0, 1).map(publicNotice) }
}

// whether background work is paused
export const frozen = async (env: StatusBindings, now: number): Promise<boolean> => (await serviceRecord(env, now)).freeze

// seconds until a closed service is worth asking again: the expected end, between a half minute and an hour
export function retryAfter(notice: ServiceNotice | null, now: number): number {
  const left = notice?.endsAt == null ? 0 : Math.ceil((notice.endsAt - now) / 1000)
  return left > 0 ? Math.min(3600, Math.max(30, left)) : 300
}

// the hourly upkeep's last finished run, read by GET /readyz and the alerts
const UPKEEP_KEY = 'upkeep'

interface UpkeepRun { at: number; failed: string[] }

export async function noteUpkeep(env: StatusBindings, run: UpkeepRun): Promise<void> {
  await env.STATUS?.put(UPKEEP_KEY, JSON.stringify(run))
}

export const lastUpkeep = async (env: StatusBindings): Promise<UpkeepRun | null> =>
  await env.STATUS?.get<UpkeepRun>(UPKEEP_KEY, { type: 'json', cacheTtl: KV_CACHE_S }) ?? null
