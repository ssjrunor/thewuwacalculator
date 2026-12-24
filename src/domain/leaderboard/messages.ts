/*
  Author: Runor Ewhro
  description: supplies fallback messages for leaderboard errors and rejected cards.
*/

import type { ApiError } from '../app/api'

type Code = ApiError['error']['code']

const REASONS: Record<Code, string> = {
  bad_link: "that's not a card link",
  not_kuro: "hmm, that link isn't from Kuro",
  fetch_failed: "couldn't grab the card from Kuro :(",
  too_large: 'that image is a bit too big',
  bad_image: "couldn't make out that image",
  not_fresh: 'this card is over 15 minutes old',
  uid_unreadable: "couldn't read this build's UID",
  unreadable: "couldn't read enough of this build",
  incomplete_build: "couldn't read this build's echoes",
  read_failed: 'this one broke on our end (x_x)',
  blocked: 'this build is blocked',
  deleted: 'its player deleted this build',
  duplicate: 'already got this one',
  rate_limited: 'too many requests, take a breather',
  unauthorized: 'sign in or claim a UID first',
  forbidden: "you can't do that one",
  not_found: "couldn't find that",
  bad_request: "something in there doesn't look right",
  turnstile_failed: "the bot check didn't pass",
  internal: 'something broke on our end (x_x)',
  suspended: 'suspended',
  muted: 'muted for now',
  not_ready: 'still getting that ready, try again in a bit',
  maintenance: 'down for maintenance, back in a bit',
  unavailable: 'the leaderboard tripped over something, try again in a bit',
}

export const reasonText = (code: Code | undefined): string => (code && REASONS[code]) || REASONS.internal
