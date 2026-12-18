/*
  Author: Runor Ewhro
  description: the Account tab's sections in the address (?s=), separate from the tab, so the profile parses an
               address without loading the tab's code.
*/

export type Section = 'signin' | 'uids' | 'privacy' | 'blocked' | 'status' | 'leave'
const SECTIONS: Section[] = ['signin', 'uids', 'privacy', 'blocked', 'status', 'leave']
export const isSection = (value: string | null): value is Section => SECTIONS.includes(value as Section)

// signed out
export type GuestSection = 'signin' | 'uids' | 'here'
const GUEST_SECTIONS: GuestSection[] = ['signin', 'uids', 'here']
export const isGuestSection = (value: string | null): value is GuestSection => GUEST_SECTIONS.includes(value as GuestSection)
