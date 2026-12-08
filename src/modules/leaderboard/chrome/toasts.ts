/*
  Author: Runor Ewhro
  description: the lines leaderboard toasts show after an action finishes.
*/

const shown = (on: boolean, what: string) => `${what} ${on ? 'shown' : 'hidden'}`

export const said = {
  // sign-in and uids
  signedIn: 'welcome back (^_^)/',
  signInCancelled: 'sign-in cancelled',
  signInFailed: "sign-in didn't go through (>_<)",
  suspended: 'this account is suspended',
  signedOut: 'signed out, see ya o/',
  uidClaimed: 'UID claimed \\(^o^)/',
  uidUnlinked: 'UID unlinked',
  uidReleased: 'UID released',
  loginRemoved: (provider: string) => `${provider} removed`,
  accountDeleted: 'account deleted. take care',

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
} as const
