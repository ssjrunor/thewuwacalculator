/*
  Author: Runor Ewhro
  description: displays leaderboard notifications and request errors.
*/

export { failed, notify } from '@/application/ui/notify'

const shown = (on: boolean, what: string) => `${what} ${on ? 'shown' : 'hidden'}`

export const messages = {
  // uids
  uidClaimed: 'UID claimed \\(^o^)/',
  uidUnlinked: 'UID unlinked',
  uidReleased: 'UID released',

  // the discord roles the leaderboard's scores grant (chrome/register.tsx)
  discordSolon: "discord linked. SOLON?! role's yours \\(^o^)/",
  discordSon: "discord linked. SON?! role's yours (^_^)/",
  discordNone: 'discord linked. no SON?! build yet',

  // privacy and people
  pinCount: (on: boolean) => shown(on, 'pin count'),
  uid: (on: boolean) => shown(on, 'UID'),
  profile: (on: boolean) => on ? 'profile visible again' : "you're anonymous now, sneaky",

  // profile and looks
  profileSaved: 'profile saved',
  profileSavedInReview: 'saved! new images show once staff approve',
  lookSaved: 'look saved, looking good',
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
  readQueued: 'reading it again',
  readDismissed: 'read dismissed',
  nameUsed: 'name set, report closed',
  readsQueued: (queued: number, skipped: number) => `reading ${queued} again${skipped ? `, ${skipped} couldn't be` : ''}`,
  appealDecided: (granted: boolean) => granted ? 'appeal granted' : 'appeal denied',
  contentCleared: 'content cleared',
  reviewed: 'marked reviewed',
  image: (approved: boolean) => approved ? 'image approved' : 'image rejected',
} as const
