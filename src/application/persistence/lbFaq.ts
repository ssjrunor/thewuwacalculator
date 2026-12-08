/*
  Author: Runor Ewhro
  description: persists that the leaderboard questions were read through once,
               so the held first-visit read does not open again.
*/

const LB_FAQ_STORE = 'read-lb-faq'
// a version change asks everyone to read the answers again; it changes with the answers
const LB_FAQ_VERSION = '1'

export function isLbFaqRead(): boolean {
  try {
    return localStorage.getItem(LB_FAQ_STORE) === LB_FAQ_VERSION
  } catch {
    return false
  }
}

export function markLbFaqRead(): void {
  try {
    localStorage.setItem(LB_FAQ_STORE, LB_FAQ_VERSION)
  } catch {
    // failed writes leave the read unpersisted, so it is held again next visit
  }
}
