/*
  Author: Runor Ewhro
  description: tracks unsaved profile edits and applies the preview across the app.
*/

import type { PlayerProfileResponse } from '@/domain/leaderboard/api'
import type { MediaItem } from '@/domain/app/api'
import type { ImageFrame, ProfileDoc } from '@/domain/app/profile'
import { queryClient } from '@/shared/lib/queryClient'
import { invalidateLb, lbKeys } from '../core/api/queries'
import { PICK_TYPES, PrepareError, prepareImage } from '../media/prepareImage'
import { errorText } from '@/application/server/errors'
import { createStore, useStore } from '@/shared/lib/externalStore'
import { appApi } from '@/application/server/api'

export const MAX = { bio: 280, label: 24, links: 4, featured: 6 }
export type Pic = 'avatar' | 'banner'

export interface Draft {
  displayName: string
  bio: string
  links: Array<{ label: string; url: string }>
  accent: string | null
  // retain the secondary accent on profiles without the Angel role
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
  // review status by image ID
  media: Map<string, MediaItem['status']>
  busy: Pic | 'save' | null
  note: string | null
}

const draftOf = (doc: ProfileDoc | null, featured: string[]): Draft => ({
  displayName: doc?.displayName ?? '', bio: doc?.bio ?? '', links: doc?.links.map((l) => ({ ...l })) ?? [],
  accent: doc?.accent ?? null, accent2: doc?.accent2 ?? null, avatar: doc?.avatar ?? null, banner: doc?.banner ?? null,
  avatarFrame: doc?.avatarFrame ?? null, bannerFrame: doc?.bannerFrame ?? null, featured: [...featured],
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
    privacy: { followers: d.followers },
  }
}

// validate the draft before submission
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
  const d = draftOf(profile.profile, profile.featured)
  put({ draft: d, base: d, busy: null, note: null })
  appApi.myMedia().then((r) => put({ media: new Map(r.media.map((m) => [m.id, m.status])) }), () => undefined)
}
export const endDraft = () => { if (store.get().draft) put({ draft: null, base: null, busy: null, note: null }) }
// accept a partial update or a function of the current draft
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

// cache the merged profile by profile and draft identity
let made: { from: PlayerProfileResponse; draft: Draft; out: PlayerProfileResponse } | null = null
// apply the active draft to the viewer's profile
export function applyDraft(profile: PlayerProfileResponse | null, draft: Draft | null): PlayerProfileResponse | null {
  if (!profile || !draft) return profile
  if (made?.from === profile && made.draft === draft) return made.out
  const out = { ...profile, profile: docOf(draft), featured: draft.featured }
  made = { from: profile, draft, out }
  return out
}

// show uploads to the owner while staff review them
export function pickImage(purpose: Pic) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = PICK_TYPES
  input.onchange = () => {
    const file = input.files?.[0]
    if (!file) return
    put({ busy: purpose, note: null })
    // resize uploads and strip metadata while preserving animated GIF frames
    prepareImage(file, purpose).then((image) => appApi.upload(purpose, image)).then((m) => {
      put({ media: new Map(store.get().media).set(m.id, m.status) })
      editDraft({ [purpose]: m.id, [`${purpose}Frame`]: null })
    }, (e: unknown) => put({ note: e instanceof PrepareError ? e.message : errorText(e) })).finally(() => put({ busy: null }))
  }
  input.click()
}

// return the pending review flag on success or null on failure
export async function saveDraft(): Promise<{ review: boolean } | null> {
  const d = store.get().draft, b = store.get().base
  if (!d || !b) return null
  const wrong = problem(d)
  if (wrong) { put({ note: wrong }); return null }
  put({ busy: 'save', note: null })
  try {
    const doc = docOf(d)
    const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y)
    await Promise.all([same(doc, docOf(b)) ? null : appApi.putProfile(doc),
      same(d.featured, b.featured) ? null : appApi.putDocument('featured', { builds: d.featured })])
    // display the saved profile during reload
    queryClient.setQueryData<PlayerProfileResponse>(lbKeys.myProfile(), (p) => p ? { ...p, profile: doc, featured: d.featured } : p)
    // refresh visible lists that include the viewer's profile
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
