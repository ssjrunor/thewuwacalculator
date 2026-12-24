/*
  Author: Runor Ewhro
  description: the account's toast messages: sign-in, sign-out and logins, discord, blocks, appeals, uploads, and a
               curator acting as someone.
*/

export const accountMessages = {
  signedIn: 'welcome back (^_^)/',
  signInCancelled: 'sign-in cancelled',
  signInFailed: "sign-in didn't go through (>_<)",
  signInDuplicate: 'this account already has one of those',
  suspended: 'this account is suspended',
  signedOut: 'signed out, see ya o/',
  loginRemoved: (provider: string) => `${provider} removed`,
  accountDeleted: 'account deleted. take care',

  // discord linked roles; a feature adds the lines for the roles it grants (registerDiscordResults)
  discordNoAccount: "discord linked, but it isn't on a thewuwacalculator account",
  discordCancelled: 'discord link cancelled',
  discordFailed: "discord link didn't go through (>_<)",

  blocked: 'blocked',
  unblocked: 'unblocked',
  appealSent: 'appeal sent, fingers crossed',
  uploaded: 'uploaded, waiting on staff',
  uploadDeleted: 'upload deleted',

  actingOn: 'acting as them now',
  actingOff: 'back to you',
  actingFailed: "couldn't start acting",
} as const
