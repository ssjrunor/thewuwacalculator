/*
  Author: Runor Ewhro
  description: defines card reader results, rejected submissions and fields for staff review.
*/

import type { BuildSnapshot } from '@/domain/leaderboard/snapshot'

// matches card_reads.outcome
export type ReadOutcome = 'ok' | 'uid_unreadable' | 'unreadable' | 'unsupported'

// why a read was not accepted; several can apply to one read
export type ReadIssue =
  | 'not_bot_card'          // the fixed card frame does not match the bot's
  | 'uid_unverified'        // the two uid reads were not both complete and equal
  | 'resonator_unresolved'  // no single resonator matched
  | 'weapon_unresolved'
  | 'echo_unresolved'       // an echo, its set or its main stat could not be identified
  | 'echo_missing'          // an empty echo slot; found on stored reads, and the reader accepts empty slots
  | 'substat_not_exact'     // a value had to be snapped to the nearest roll
  | 'substat_unread'        // a printed substat row produced no reading

// flag accepted reads for staff review
export type ReadFlag =
  | 'name_blank'           // the card prints no player name
  | 'name_obscured'        // portrait art sits behind the name, so the name is not read
  | 'name_unread'          // the name was printed but no text came back
  | 'name_edge'            // the name starts or ends with punctuation, which a decoration may have been read as
  | 'name_unconfirmed'     // the name is one model's guess (a script only one model reads), which no second read confirmed
  | 'resonator_by_art'     // the name line matched no resonator, so the portrait selected it
  | 'weapon_disagrees'     // the weapon's name and icon matched different weapons, and the icon selected it
  | 'weapon_unread'        // no weapon was read (the card can draw a blank panel); scenarios score with their own
  | 'level_unread'         // the resonator level was not read
  | 'weapon_level_unread'
  | 'skill_unread'         // at least one skill level was not read

export interface EchoReadConfidence {
  slot: number
  resolved: boolean
  // per substat key: exact, corrected or snapped
  substats: Record<string, 'exact' | 'corrected' | 'snapped'>
  // printed rows that produced no reading
  unreadRows: number
}

export interface ReadConfidence {
  frameScore: number
  botFrame: boolean
  uidAgreed: boolean
  // unresolved resonator gender
  resonatorCandidates: string[]
  echoes: EchoReadConfidence[]
  issues: ReadIssue[]
  // flag one-character corrections for review when exactly one legal value matches
  review?: ReadReview[]
  // doubts about an accepted read's other fields; absent when there are none
  flags?: ReadFlag[]
}

export interface ReadReview {
  slot: number
  // substat key such as defPercent
  key: string
}

export interface BuildReadResult {
  parserVer: string
  outcome: ReadOutcome
  uid: string | null
  resonatorId: string | null
  // present for successful reads
  snapshot: BuildSnapshot | null
  // build rejected solely for its UID, with the best available UID or an empty string for staff correction
  awaitingUid?: BuildSnapshot
  confidence: ReadConfidence
  // milliseconds the parse took in the page
  ms: number
  // elapsed time in milliseconds from browser launch to close, measured by the service
  wallMs?: number
  // parser error code such as invalid_image_size
  error?: string
  // cut-outs of the card where the read was in doubt, for a second read (the server's ai checks): `name` is the player
  // name line as a base64 png, present when a name flag other than name_blank was raised
  evidence?: ReadEvidence
}

export interface ReadEvidence {
  name?: string
}
