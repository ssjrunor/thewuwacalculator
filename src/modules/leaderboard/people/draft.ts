/*
  Author: Runor Ewhro
  description: the draft of the profile being edited. while it is open, every surface of the viewer's own profile
               reads it. saving replaces the profile document except its privacy; images upload when selected.
*/

import type { MediaItem, PlayerProfileResponse } from '@/domain/leaderboard/api'
import type { ImageFrame, ProfileDoc } from '@/domain/leaderboard/documents'
import { queryClient } from '@/shared/lib/queryClient'
import { lbApi } from '../core/api/client'
import { invalidateLb, lbKeys } from '../core/api/queries'
import { PICK_TYPES, PrepareError, prepareImage } from '../media/prepareImage'
import { errorText } from '../core/errors'
import { createStore, useStore } from '../core/store'

export const MAX = { bio: 280, label: 24, links: 4, featured: 6 }
export type Pic = 'avatar' | 'banner'

export interface Draft {
  displayName: string
  bio: string
  links: Array<{ label: string; url: string }>
  accent: string | null
  // an angel's second accent, stored on the document also for an account without the role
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
  // the profile when editing began
  base: Draft | null
  // the review status of the viewer's image ids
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

// a draft's validation error, checked before the request
function problem(d: Draft): string | null {
  for (const l of d.links) {
    if (!l.label.trim() && !l.url.trim()) continue
    if (!l.label.trim()) return 'each link needs a label'
    try { if (new URL(l.url.trim()).protocol !== 'https:') return 'links need https://' } catch { return `"${l.url}" isn't a full link` }
  }
  return null
}

const store = createStore<State>({ draft: null, base: null, media: new Map(), busy: null, note: null })
const put = (next: Partial<State>) => store.set(next)

export const useDraftState = () => useStore(store)
export const useDraft = () => useStore(store, (s) => s.draft)

export function beginDraft(profile: PlayerProfileResponse) {
  const d = draftOf(profile.profile)
  put({ draft: d, base: d, busy: null, note: null })
  lbApi.myMedia().then((r) => put({ media: new Map(r.media.map((m) => [m.id, m.status])) }), () => undefined)
}
export const endDraft = () => { if (store.get().draft) put({ draft: null, base: null, busy: null, note: null }) }
// changes the draft by a patch, or by a function of the current draft
export const editDraft = (patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => {
  const d = store.get().draft
  if (d) put({ draft: { ...d, ...(typeof patch === 'function' ? patch(d) : patch) }, note: null })
}

// the fields that differ from the profile when editing began
export function changes(s: State = store.get()): number {
  const { draft: d, base: b } = s
  if (!d || !b) return 0
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
  return [d.displayName.trim() === b.displayName.trim(), d.bio.trim() === b.bio.trim(), same(d.links, b.links), d.accent === b.accent,
    d.accent2 === b.accent2, d.avatar === b.avatar && same(d.avatarFrame, b.avatarFrame), d.banner === b.banner && same(d.bannerFrame, b.bannerFrame),
    same(d.featured, b.featured)].filter((x) => !x).length
}

// the profile with the draft applied, cached per profile and draft so readers receive a stable object
let made: { from: PlayerProfileResponse; draft: Draft; out: PlayerProfileResponse } | null = null
// the viewer's own profile with the open draft applied, if any
export function applyDraft(profile: PlayerProfileResponse | null, draft: Draft | null): PlayerProfileResponse | null {
  if (!profile || !draft) return profile
  if (made?.from === profile && made.draft === draft) return made.out
  const out = { ...profile, profile: docOf(draft) }
  made = { from: profile, draft, out }
  return out
}

// pick an image from the device and upload it; it shows at once to its owner and is in review until staff approve it
export function pickImage(purpose: Pic) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = PICK_TYPES
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    put({ busy: purpose, note: null })
    // scale and re-encode before upload, which shrinks large photos and removes their metadata; animated gifs retain
    // their frames
    prepareImage(file, purpose).then((image) => lbApi.upload(purpose, image)).then((m) => {
      put({ media: new Map(store.get().media).set(m.id, m.status) })
      editDraft({ [purpose]: m.id, [`${purpose}Frame`]: null })
    }, (e: unknown) => put({ note: e instanceof PrepareError ? e.message : errorText(e) })).finally(() => put({ busy: null }))
  }
  input.click()
}

// saves the draft; resolves with whether new images are waiting for review, or null when the save failed
export async function saveDraft(): Promise<{ review: boolean } | null> {
  const d = store.get().draft, b = store.get().base
  if (!d || !b) return null
  const wrong = problem(d)
  if (wrong) { put({ note: wrong }); return null }
  put({ busy: 'save', note: null })
  try {
    const doc = docOf(d)
    await lbApi.putProfile(doc)
    // show the saved profile while it reloads
    queryClient.setQueryData<PlayerProfileResponse>(lbKeys.myProfile(), (p) => p ? { ...p, profile: doc } : p)
    // refetch every list in view, because they show the viewer's name and look
    void invalidateLb()
    const review = (d.avatar !== b.avatar && d.avatar != null && store.get().media.get(d.avatar) !== 'approved')
      || (d.banner !== b.banner && d.banner != null && store.get().media.get(d.banner) !== 'approved')
    put({ draft: null, base: null, busy: null })
    return { review }
  } catch (e) {
    put({ busy: null, note: errorText(e) })
    return null
  }
}
