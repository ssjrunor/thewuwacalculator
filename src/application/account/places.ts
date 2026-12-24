/*
  Author: Runor Ewhro
  description: where the account's own pages are, given by the feature that shows them (the leaderboard's profile),
               and what a feature adds to the account's returns: the discord lines for the roles it grants.
*/

export interface AccountPlaces {
  // the viewer's own page, with a build opened
  home: (buildId?: string | null) => string
  // the account's settings, at one section
  account: (section?: string) => string
}

let places: AccountPlaces = { home: () => '/', account: () => '/' }

export const setAccountPlaces = (next: AccountPlaces) => { places = next }
export const accountPlaces = (): AccountPlaces => places

// a discord linked roles result (?discord=) with its toast line and whether it is bad
export type DiscordLine = [string, boolean]
const discordLines = new Map<string, DiscordLine>()

export function registerDiscordResults(lines: Record<string, DiscordLine>) {
  for (const [result, line] of Object.entries(lines)) discordLines.set(result, line)
}
export const discordLine = (result: string): DiscordLine | undefined => discordLines.get(result)
