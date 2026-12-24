/*
  Author: Runor Ewhro
  description: polls submission status until the service accepts or rejects a card.
*/

import { useEffect, useState } from 'react'
import type { SubmissionStatusResponse } from '@/domain/leaderboard/api'
import { reasonText } from '@/domain/leaderboard/messages'
import { lbApi } from '../core/api/client'
import { resName } from '../core/game'

const READING = new Set(['pending', 'reading'])
const TERMINAL = new Set(['rejected', 'scored', 'insufficient_data'])
const EVERY_MS = 2000
// limit scoring polls because scoring may wait for a ruleset
const READ_FOR_MS = 180_000
const SCORE_FOR_MS = 300_000
// the longest wait between polls while the service does not respond
const MISS_MAX_MS = 30_000

interface SubmissionTrack {
  status: SubmissionStatusResponse | null
  // the read or scoring exceeded its limit, and polling stopped
  stalled: boolean
  // set when the last poll got no response; tracking continues more slowly until one arrives
  unreachable?: boolean
}

// refresh the owner list when the build appears and when scoring finishes
export function useSubmissionTrack(first: SubmissionStatusResponse | null, onSettled?: (status: SubmissionStatusResponse) => void): SubmissionTrack {
  const [track, setTrack] = useState<SubmissionTrack>({ status: first, stalled: false })
  const [prev, setPrev] = useState(first)
  if (prev !== first) { setPrev(first); setTrack({ status: first, stalled: false }) }

  useEffect(() => {
    if (!first) return
    let live = true
    let timer = 0
    const started = Date.now()
    let scoringSince: number | null = null
    let settled: string | null = null
    const settle = (status: SubmissionStatusResponse) => {
      const phase = TERMINAL.has(status.status) ? 'finished' : 'read'
      if (settled !== phase) { settled = phase; onSettled?.(status) }
    }
    const step = (status: SubmissionStatusResponse) => {
      if (!live) return
      setTrack({ status, stalled: false })
      if (status.buildId || TERMINAL.has(status.status)) settle(status)
      if (TERMINAL.has(status.status)) return
      const now = Date.now()
      if (status.status === 'scoring') scoringSince ??= now
      const over = READING.has(status.status) ? now - started > READ_FOR_MS : now - (scoringSince ?? now) > SCORE_FOR_MS
      if (over) { setTrack({ status, stalled: true }); return }
      timer = window.setTimeout(poll, EVERY_MS)
    }
    // a missed response can be a restarting service, so retry with a growing delay
    let misses = 0
    const missed = () => {
      if (!live) return
      misses += 1
      setTrack((t) => ({ ...t, unreachable: true }))
      timer = window.setTimeout(poll, Math.min(EVERY_MS * 2 ** misses, MISS_MAX_MS))
    }
    const poll = () => { lbApi.submissionStatus(first.cardId).then((status) => { misses = 0; step(status) }, missed) }
    // track from the first response, which is in state
    if (first.buildId || TERMINAL.has(first.status)) settle(first)
    if (!TERMINAL.has(first.status)) timer = window.setTimeout(poll, EVERY_MS)
    return () => { live = false; window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read the callback when the submission completes
  }, [first?.cardId])

  return track
}

// use the service's scoring status for builds without verified teams
export function trackText(status: SubmissionStatusResponse, stalled: boolean): { text: string; tone: 'wait' | 'ok' | 'bad' } {
  // the resonator is set once the submission is read into a build
  const resonatorId = status.resonatorId ?? null
  const named = resonatorId ? resName(resonatorId) : null
  switch (status.status) {
    case 'pending':
    case 'reading':
      return stalled
        ? { text: 'exercise patience, it\'s not done reading yet.', tone: 'wait' }
        : { text: 'deciphering...', tone: 'wait' }
    case 'rejected':
      return { text: reasonText(status.rejectReason), tone: 'bad' }
    case 'scored':
      // a build hidden by staff returns scored with active false
      if (status.active === false) return { text: `${named ?? 'build'} is hidden`, tone: 'ok' }
      if (status.verified === false) return { text: `${named ?? 'build'} scored, awaiting verification`, tone: 'ok' }
      return { text: named ? `${named} is on the board (^_^)` : 'on the board (^_^)', tone: 'ok' }
    case 'insufficient_data':
      return { text: `no ${named ? `${named} ` : ''}scores yet`, tone: 'ok' }
    case 'scoring':
      return stalled
        ? { text: `deciphered, evaluating ${named ?? 'build'} is slow`, tone: 'ok' }
        : { text: named ? `deciphered, evaluating ${named}...` : 'deciphered, evaluating...', tone: 'wait' }
  }
}
