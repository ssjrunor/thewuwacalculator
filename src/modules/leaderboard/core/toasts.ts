/*
  Author: Runor Ewhro
  description: the leaderboard's toast messages, and the two functions that show a report or a failed request.
*/

import { useTstStr } from '@/shared/util/toastStore'
import { errorText } from './errors'

// a short message in the app's toast corner
export function notify(text: string, bad = false) {
  useTstStr.getState().show({ content: text, variant: bad ? 'error' : 'success' })
}

// shows a failed request's message
export const failed = (error: unknown) => notify(errorText(error), true)

const shown = (on: boolean, what: string) => `${what} ${on ? 'shown' : 'hidden'}`

export const messages = {
  // sign-in and uids
  signedIn: 'welcome back (^_^)/',
  signInCancelled: 'sign-in cancelled',
  signInFailed: "sign-in didn't go through (>_<)",
  signInDuplicate: 'this account already has one of those',
  suspended: 'this account is suspended',
  signedOut: 'signed out, see ya o/',
  uidClaimed: 'UID claimed \\(^o^)/',
  uidUnlinked: 'UID unlinked',
  uidReleased: 'UID released',
  loginRemoved: (provider: string) => `${provider} removed`,
  accountDeleted: 'account deleted. take care',

  // discord linked roles
  discordSolon: "discord linked. SOLON?! role's yours \\(^o^)/",
  discordSon: "discord linked. SON?! role's yours (^_^)/",
  discordNone: 'discord linked. no SON?! build yet',
  discordNoAccount: "discord linked, but it isn't on a leaderboard account",
  discordCancelled: 'discord link cancelled',
  discordFailed: "discord link didn't go through (>_<)",

  // privacy and people
  pinCount: (on: boolean) => shown(on, 'pin count'),
  uid: (on: boolean) => shown(on, 'UID'),
  profile: (on: boolean) => on ? 'profile visible again' : "you're anonymous now, sneaky",
  blocked: 'blocked',
  unblocked: 'unblocked',
  appealSent: 'appeal sent, fingers crossed',

  // profile and looks
  profileSaved: 'profile saved',
  profileSavedInReview: 'saved! new images show once staff approve',
  lookSaved: 'look saved, looking good',
  uploaded: 'uploaded, waiting on staff',
  uploadDeleted: 'upload deleted',
  presetSaved: (name: string) => `saved "${name}"`,

  // builds and views
  buildSaved: 'build saved (^_^)b',
  buildSavedHere: 'saved in this browser',
  buildUnsaved: 'removed from saved',
  savesFull: (cap: number) => `your saved builds are full (${cap})`,
  build: (on: boolean) => on ? 'build visible again' : 'build hidden',
  buildDeleted: 'build deleted',
  viewSaved: (name: string) => `saved "${name}"`,
  viewDeleted: (name: string) => `deleted "${name}"`,
  copyUnsupported: "this browser can't copy images",
  linkCopied: 'link copied',
  copyFailed: "couldn't copy that (._.)",
  captureFailed: 'capture failed (._.)',

  // staff
  rereadQueued: 're-read queued',
  rescoreQueued: 'rescore queued',
  filledIn: 'build filled in, thanks',
  verified: 'verified and ranked',
  unverified: 'build unverified',
  staffHidden: 'build hidden',
  movedTo: (uid: string) => `moved to UID ${uid}`,
  sanctioned: (kind: string) => `${kind.toLowerCase()} issued`,
  reportResolved: 'report resolved',
  reportDismissed: 'report dismissed',
  reportTaken: (taken: boolean) => taken ? "report's yours" : 'report released',
  appealDecided: (granted: boolean) => granted ? 'appeal granted' : 'appeal denied',
  contentCleared: 'content cleared',
  reviewed: 'marked reviewed',
  image: (approved: boolean) => approved ? 'image approved' : 'image rejected',
  actingOn: 'acting as them now',
  actingOff: 'back to you',
  actingFailed: "couldn't start acting",
} as const
