/*
  Author: Runor Ewhro
  description: checks whether a card is fresh enough for a login: the bot draws cards only for the bound account, so a
               card first drawn minutes ago proves control of the uid, and an older date proves nothing.
*/

// allowed clock difference with kuro's servers
export const CLOCK_SKEW_MS = 60_000

export function cardAgeMs(lastModified: number, now: number): number {
  return now - lastModified
}

export function isFreshCard(lastModified: number, now: number, maxAgeSeconds: number): boolean {
  const age = cardAgeMs(lastModified, now)
  return age >= -CLOCK_SKEW_MS && age <= maxAgeSeconds * 1000
}
