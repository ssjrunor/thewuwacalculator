/*
  Author: Runor Ewhro
  description: the profile being edited in place. while a draft is open, every surface that reads the viewer's own
               profile (their page, their rows on boards, their hover card, their profiles row) reads the draft
               instead, so what they edit is what others will see. saving replaces the profile document except its
               privacy; images upload as soon as they are picked.
*/

import { useSyncExternalStore } from 'react'
import type { MediaItem, PlayerProfileResponse, RowLook } from '@/domain/leaderboard/api'
import type { ImageFrame, ProfileDoc } from '@/domain/leaderboard/documents'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../api/client'
import { lbKeys } from '../api/queries'
import { PICK_TYPES, PrepareError, prepareImage } from '../lib/prepareImage'
import { errorText } from '../model/cardTrack'

export const MAX = { bio: 280, label: 24, links: 4, featured: 6 }
export type Pic = 'avatar' | 'banner'

export interface Draft {
  displayName: string
  bio: string
  links: Array<{ label: string; url: string }>
  accent: string | null
  // an angel's second accent; stored on the document even when the account is not an angel
  accent2: string | null
  avatar: string | null
  banner: string | null
  avatarFrame: ImageFrame | null
  bannerFrame: ImageFrame | null
  featured: string[]
  followers: boolean
}

interface State {
  draft: Draft | null
  // the profile as it was when editing began
  base: Draft | null
  // the review status of each image id the viewer owns
  media: Map<string, MediaItem['status']>
  busy: Pic | 'save' | null
  note: string | null
}

const draftOf = (doc: ProfileDoc | null): Draft => ({
  displayName: doc?.displayName ?? '', bio: doc?.bio ?? '', links: doc?.links.map((l) => ({ ...l })) ?? [],
  accent: doc?.accent ?? null, accent2: doc?.accent2 ?? null, avatar: doc?.avatar ?? null, banner: doc?.banner ?? null,
  avatarFrame: doc?.avatarFrame ?? null, bannerFrame: doc?.bannerFrame ?? null, featured: doc?.featured ?? [],
  followers: doc?.privacy.followers ?? true,
})

function docOf(d: Draft): ProfileDoc {
  return {
    ...(d.displayName.trim() ? { displayName: d.displayName.trim() } : {}),
    ...(d.bio.trim() ? { bio: d.bio.trim() } : {}),
    links: d.links.filter((l) => l.label.trim() && l.url.trim()).map((l) => ({ label: l.label.trim(), url: l.url.trim() })),
    ...(d.accent ? { accent: d.accent } : {}),
    ...(d.accent2 ? { accent2: d.accent2 } : {}),
    ...(d.avatar ? { avatar: d.avatar } : {}),
    ...(d.banner ? { banner: d.banner } : {}),
    ...(d.avatar && d.avatarFrame ? { avatarFrame: d.avatarFrame } : {}),
    ...(d.banner && d.bannerFrame ? { bannerFrame: d.bannerFrame } : {}),
    featured: d.featured,
    privacy: { followers: d.followers },
  }
}

// what is wrong with a draft, before the service says so
function problem(d: Draft): string | null {
  for (const l of d.links) {
    if (!l.label.trim() && !l.url.trim()) continue
    if (!l.label.trim()) return 'each link needs a label'
    try { if (new URL(l.url.trim()).protocol !== 'https:') return 'links need https://' } catch { return `"${l.url}" isn't a full link` }
  }
  return null
}

let state: State = { draft: null, base: null, media: new Map(), busy: null, note: null }
const subs = new Set<() => void>()
const put = (next: Partial<State>) => { state = { ...state, ...next }; for (const f of subs) f() }
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

export const useDraftState = () => useSyncExternalStore(subscribe, () => state)
export const useDraft = () => useSyncExternalStore(subscribe, () => state.draft)

export function beginDraft(profile: PlayerProfileResponse) {
  const d = draftOf(profile.profile)
  put({ draft: d, base: d, busy: null, note: null })
  lbApi.myMedia().then((r) => put({ media: new Map(r.media.map((m) => [m.id, m.status])) }), () => undefined)
}
export const endDraft = () => { if (state.draft) put({ draft: null, base: null, busy: null, note: null }) }
// changes the draft by a patch, or by a patch made from the draft as it is now
export const editDraft = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
  const d = state.draft
  if (d) put({ draft: { ...d, ...(typeof patch === 'function' ? patch(d) : patch) }, note: null })
}

// the fields that differ from the profile as editing began
export function changes(s: State = state): number {
  const { draft: d, base: b } = s
  if (!d || !b) return 0
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  return [d.displayName.trim() === b.displayName.trim(), d.bio.trim() === b.bio.trim(), same(d.links, b.links), d.accent === b.accent,
    d.accent2 === b.accent2, d.avatar === b.avatar && same(d.avatarFrame, b.avatarFrame), d.banner === b.banner && same(d.bannerFrame, b.bannerFrame),
    same(d.featured, b.featured)].filter((x) => !x).length
}

// the drafted profile, made once per profile and draft so readers get a stable object
let made: { from: PlayerProfileResponse; draft: Draft; out: PlayerProfileResponse } | null = null
// the viewer's own profile with the open draft applied; as it is when no draft is open
export function applyDraft(profile: PlayerProfileResponse | null, draft: Draft | null): PlayerProfileResponse | null {
  if (!profile || !draft) return profile
  if (made?.from === profile && made.draft === draft) return made.out
  const out = { ...profile, profile: docOf(draft) }
  made = { from: profile, draft, out }
  return out
}

// the drafted look of the viewer's rows outside their profile, as the service would send it; null when plain
export function draftLook(draft: Draft, angel: boolean): RowLook | null {
  const name = draft.displayName.trim() || null
  if (!draft.accent && !draft.banner && !angel) return null
  return { displayName: name, accent: draft.accent, avatar: draft.avatar, banner: draft.banner, avatarFrame: draft.avatarFrame,
    bannerFrame: draft.bannerFrame, ...(angel ? { angel: true as const, accent2: draft.accent2 } : {}) }
}

// picks an image from the device and uploads it; it shows at once and stays in review until staff approve it
export function pickImage(purpose: Pic) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = PICK_TYPES
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    put({ busy: purpose, note: null })
    // scale and re-encode before upload, which shrinks large photos and strips their metadata; animated gifs keep
    // their frames
    prepareImage(file, purpose).then((image) => lbApi.upload(purpose, image)).then((m) => {
      put({ media: new Map(state.media).set(m.id, m.status) })
      editDraft({ [purpose]: m.id, [`${purpose}Frame`]: null })
    }, (e: unknown) => put({ note: e instanceof PrepareError ? e.message : errorText(e) })).finally(() => put({ busy: null }))
  }
  input.click()
}

// saves the draft; resolves with whether new images now wait for review, or null when it was not saved
export async function saveDraft(): Promise<{ review: boolean } | null> {
  const d = state.draft, b = state.base
  if (!d || !b) return null
  const wrong = problem(d)
  if (wrong) { put({ note: wrong }); return null }
  put({ busy: 'save', note: null })
  try {
    const doc = docOf(d)
    await lbApi.putProfile(doc)
    // the page shows the saved profile while it reloads, so nothing flashes back
    queryClient.setQueryData<PlayerProfileResponse>(lbKeys.myProfile(), (p) => p ? { ...p, profile: doc } : p)
    const review = (d.avatar !== b.avatar && d.avatar != null && state.media.get(d.avatar) !== 'approved')
      || (d.banner !== b.banner && d.banner != null && state.media.get(d.banner) !== 'approved')
    put({ draft: null, base: null, busy: null })
    return { review }
  } catch (e) {
    put({ busy: null, note: errorText(e) })
    return null
  }
}
