/*
  Author: Runor Ewhro
  description: the text and times of the service's notices: the platter above the submit bar while a notice stops
               nothing, and the Dock that replaces the bar while submissions are paused. both state only what changes
               and when.
*/

import type { ServiceNotice } from '@/domain/app/api'
import type { ServiceView } from '@/application/server/status'
import { hm } from '../core/text'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// how long "open again" stays after a notice that stopped something ends
export const BACK_MS = 15 * MINUTE

// 12m, 3h or 2d, rounded up so it is never 0
export const short = (ms: number): string => ms < HOUR ? `${Math.max(1, Math.ceil(ms / MINUTE))}m` : ms < DAY ? `${Math.round(ms / HOUR)}h` : `${Math.round(ms / DAY)}d`

// 40 minutes, about an hour, about 3 hours
export function about(ms: number): string {
  const minutes = Math.round(ms / MINUTE)
  return minutes < 50 ? `${minutes} minutes` : minutes <= 75 ? 'about an hour' : `about ${Math.round(minutes / 60)} hours`
}

// today at 14:00, tomorrow at 03:00, or tue, dec 22 at 03:00
export function dayAt(at: number, now: number): string {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY)
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow'
    : new Date(at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).toLowerCase()
  return `${day} at ${hm(at)}`
}

export type NoticeTone = 'calm' | 'warn' | 'bad'
export type NoticeGlyph = 'clock' | 'gauge' | 'check' | 'pause' | 'lock' | 'alert'

// a notice that stops nothing: the platter's line, and what its details show
export interface PlatterText {
  // changes when the notice text changes, so a dismissal lasts until then
  id: string
  tone: NoticeTone
  glyph: NoticeGlyph
  title: string
  sub: string
  // counts down to this time when it is set
  countTo: number | null
  // the stretch the details track shows: planned, running with no end yet, or over
  span: { from: number; to: number | null; kind: 'plan' | 'running' | 'over' }
  update: { at: number; message: string } | null
  dismissible: boolean
}

// a notice that stops submissions: the Dock in the bar's place
export interface DockText {
  tone: NoticeTone
  glyph: NoticeGlyph
  title: string
  text: string
  // a phrase and its time, at the right
  end: [string, string] | null
  // the share of the expected time passed, or null without one
  done: number | null
}

const latest = (notice: ServiceNotice) => notice.updates.at(-1) ?? null
// the Dock's title: an incident, a closed service, or ongoing maintenance
const stopped = (notice: ServiceNotice) => notice.kind === 'incident' ? 'uh... something broke'
  : notice.mode === 'closed' ? 'the service is temporarily down' : 'maintenance is ongoing'
// the platter for a notice that leaves this viewer able to submit, or for the end of one that did not; null otherwise
export function platterOf({ phase, notice }: ServiceView, ended: ServiceNotice | null, now: number): PlatterText | null {
  if (phase === 'upcoming' && notice) {
    const what = notice.mode === 'closed' ? 'maintenance' : 'scheduled maintenance'
    return { id: `${notice.id}:upcoming`, tone: 'calm', glyph: 'clock', title: `${what} ${dayAt(notice.startsAt, now)}`,
      sub: notice.endsAt ? `for ${about(notice.endsAt - notice.startsAt)}, should end around ${hm(notice.endsAt)}` : notice.message,
      countTo: notice.startsAt, span: { from: notice.startsAt, to: notice.endsAt, kind: 'plan' }, update: latest(notice), dismissible: true }
  }
  if (notice && phase && phase !== 'upcoming') {
    // in effect without stopping this viewer: an open slowdown, or staff who submit through a pause
    const slow = notice.kind === 'incident'
    return { id: `${notice.id}:${phase}:${notice.updates.length}`, tone: slow ? 'warn' : 'calm', glyph: slow ? 'gauge' : 'pause',
      title: notice.mode === 'open' ? notice.message : notice.mode === 'closed' ? 'closed to players' : 'paused for players',
      sub: notice.endsAt && notice.endsAt > now ? `back around ${hm(notice.endsAt)}` : `since ${hm(notice.startsAt)}`,
      countTo: null, span: { from: notice.startsAt, to: null, kind: 'running' }, update: latest(notice), dismissible: true }
  }
  if (!notice && !phase && ended?.resolvedAt != null && ended.mode !== 'open' && now - ended.resolvedAt < BACK_MS) {
    return { id: `${ended.id}:back`, tone: 'calm', glyph: 'check', title: ended.mode === 'closed' ? 'the service is up again' : ended.kind === 'incident' ? 'submissions are open again' : 'maintenance has concluded',
      sub: `${ended.kind === 'incident' ? 'fixed' : 'finished'} at ${hm(ended.resolvedAt)}`,
      countTo: null, span: { from: ended.startsAt, to: ended.resolvedAt, kind: 'over' }, update: null, dismissible: true }
  }
  return null
}

// the Dock while submissions are paused for this viewer
export function dockOf({ phase, notice }: ServiceView, now: number): DockText {
  if (!notice) return { tone: 'bad', glyph: 'alert', title: 'the service stopped answering', text: 'trying again every minute.', end: null, done: null }
  const update = latest(notice)
  const text = update?.message ?? notice.message
  const title = stopped(notice)
  if (notice.kind === 'incident') {
    return { tone: 'bad', glyph: 'alert', title, text, end: update ? ['updated', hm(update.at)] : ['since', hm(notice.startsAt)], done: null }
  }
  const glyph = notice.mode === 'closed' ? 'lock' : 'pause'
  if (!notice.endsAt) return { tone: 'calm', glyph, title, text, end: ['since', hm(notice.startsAt)], done: null }
  if (phase === 'late') return { tone: 'warn', glyph, title, text, end: ['was due', hm(notice.endsAt)], done: 1 }
  return { tone: 'calm', glyph, title, text, end: ['back around', hm(notice.endsAt)],
    done: Math.min(1, Math.max(0, (now - notice.startsAt) / (notice.endsAt - notice.startsAt))) }
}

// the header's word while submissions are paused or the leaderboard is not responding, or null
export function serviceWord({ mode, phase }: ServiceView): { label: string; hot: boolean } | null {
  if (!phase || phase === 'upcoming' || mode === 'open' && phase !== 'trouble') return null
  if (phase === 'incident' || phase === 'trouble') return { label: 'TROUBLE', hot: true }
  return mode === 'closed' ? { label: 'CLOSED', hot: false } : { label: 'READ-ONLY', hot: false }
}
