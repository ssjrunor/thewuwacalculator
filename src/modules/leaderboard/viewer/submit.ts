/*
  Author: Runor Ewhro
  description: opens the submission form and tracks the pending submission request.
*/

import type { SubmissionStatusResponse } from '@/domain/leaderboard/api'
import { invalidateSettled } from '../core/api/queries'
import { createStore, useStore } from '@/shared/lib/externalStore'

export interface SentSubmission {
  status: SubmissionStatusResponse
  duplicate: boolean
  sentAt: number
}

interface SubmitState {
  // the submit sheet is open; `prefill` is a link pasted to open it
  open: boolean
  prefill: string | null
  // whether the questions dialog is open, which replaces the submit bar
  faqOpen: boolean
  // defer submission until the viewer finishes the first-visit questions
  faqRequired: boolean
  sent: SentSubmission[]
}

const state = createStore<SubmitState>({ open: false, prefill: null, faqOpen: false, faqRequired: false, sent: [] })

export const useSubmit = <T>(pick: (s: SubmitState) => T): T => useStore(state, pick)

export const openSubmit = (prefill: string | null = null) => { if (!state.get().faqRequired) state.set({ open: true, prefill, faqOpen: false }) }
export const closeSubmit = () => state.set({ open: false, prefill: null })
export const openFaq = () => state.set({ faqOpen: true, open: false, prefill: null })
export const closeFaq = () => { if (!state.get().faqRequired) state.set({ faqOpen: false }) }
export const requireFaq = () => state.set({ faqOpen: true, faqRequired: true, open: false, prefill: null })
export const completeFaq = () => state.set({ faqRequired: false })
export const faqIsRequired = () => state.get().faqRequired
// reopen an incomplete introduction on the next visit
export const leaveFaq = () => state.set({ faqOpen: false, faqRequired: false })

// maximum submissions listed: the newest ten (one full submit), with three shown until expanded
const STACK = 10
// one submit's builds in their sent order, above earlier ones in the stack
export const addSent = (...submissions: SentSubmission[]) => {
  const ids = new Set(submissions.map((c) => c.status.cardId))
  state.set((s) => ({ ...s, sent: [...submissions, ...s.sent.filter((c) => !ids.has(c.status.cardId))].slice(0, STACK) }))
}
export const dropSent = (submissionId: string) => state.set((s) => ({ ...s, sent: s.sent.filter((c) => c.status.cardId !== submissionId) }))
// refresh affected queries after parsing and scoring
export const noteSettled = (buildId?: string) => { void invalidateSettled(buildId) }
