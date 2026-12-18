/*
  Author: Runor Ewhro
  description: persists whether the submit sheet opens with the card source reel: true until one of the player's cards
               is accepted or they hide it.
*/

const LB_CARD_SOURCE_STORE = 'lb-card-source-known'

export function isCardSourceKnown(): boolean {
  try {
    return localStorage.getItem(LB_CARD_SOURCE_STORE) === '1'
  } catch {
    return false
  }
}

export function markCardSourceKnown(): void {
  try {
    localStorage.setItem(LB_CARD_SOURCE_STORE, '1')
  } catch {
    // a failed write only shows the capture steps again on the next visit
  }
}
