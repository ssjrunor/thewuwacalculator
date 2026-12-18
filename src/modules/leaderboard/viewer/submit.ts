/*
  Author: Runor Ewhro
  description: opens the submit sheet (from the header, U, or a card link pasted anywhere) and the questions dialogue,
               and tracks the cards sent from this tab until they are scored or refused.
*/

import type { CardStatusResponse } from '@/domain/leaderboard/api'
import { invalidateSettled } from '../core/api/queries'
import { createStore, useStore } from '../core/store'

export interface SentCard {
  status: CardStatusResponse
  duplicate: boolean
  sentAt: number
}

interface SubmitState {
  // the submit sheet is open; `prefill` is a link pasted to open it
  open: boolean
  prefill: string | null
  // whether the questions dialog is open, which replaces the submit bar
  faqOpen: boolean
  // the first visit's questions: the dialogue stays open until every answer is read, and the submit sheet waits for it
  faqRequired: boolean
  sent: SentCard[]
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
// leaving the leaderboard closes the dialogue; an unfinished first visit opens it again next time
export const leaveFaq = () => state.set({ faqOpen: false, faqRequired: false })

// maximum submitted cards listed: the newest ten (one full submission), with three shown until expanded
const STACK = 10
// the submission's cards in their sent order, above earlier ones in the stack
export const addSent = (...cards: SentCard[]) => {
  const ids = new Set(cards.map((c) => c.status.cardId))
  state.set((s) => ({ ...s, sent: [...cards, ...s.sent.filter((c) => !ids.has(c.status.cardId))].slice(0, STACK) }))
}
export const dropSent = (cardId: string) => state.set((s) => ({ ...s, sent: s.sent.filter((c) => c.status.cardId !== cardId) }))
// refetch the visible reads a card can change once it is read or scored (core/api/queries.ts invalidateSettled)
export const noteSettled = (buildId?: string) => { void invalidateSettled(buildId) }
