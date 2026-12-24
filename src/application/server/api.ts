/*
  Author: Runor Ewhro
  description: the platform's routes on the app's server: the viewer, sign-in and accounts, the inbox, blocks,
               sanctions and appeals, profile text and images, moderation, and the app's status. features call their own
               routes through their own clients (the leaderboard's core/api/client.ts).
*/

import type { Appeal, AppealDecision, ActRequest, ActResponse, ApiError, BlocksResponse, DocumentResponse, LoginProvider, MediaItem, MediaListResponse, MediaPurpose, MeResponse, NotificationsResponse, OwnSanctionsResponse, ProvidersResponse, Sanction, SanctionRequest, ServiceStatus, StaffAppealsResponse, StaffDocumentsResponse } from '@/domain/app/api'
import type { AnyDoc, DocumentKind } from '@/domain/leaderboard/documents'
import type { ProfileDoc } from '@/domain/app/profile'
import { call as serverCall, failureOf, PLATFORM, query, SERVER, type CallInit } from './client'

const call = <T>(path: string, init?: CallInit) => serverCall<T>(PLATFORM, path, init)

// the image at an https link as a file for prepareImage, fetched by the worker because most image hosts block
// cross-origin fetches
async function linkedImage(url: string): Promise<File> {
  const response = await fetch(`${PLATFORM}/media/link`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
  })
  if (!response.ok) throw failureOf(response.status, await response.json().catch(() => null) as ApiError | null)
  const blob = await response.blob()
  const name = new URL(url).pathname.split('/').pop() || 'image'
  return new File([blob], name, { type: blob.type })
}

export const appApi = {
  // what the app and its features accept now, and their notices (status.ts)
  status: () => call<ServiceStatus>('/status'),
  // the signed-in viewer, requested first at high priority, because the chrome renders from it
  me: () => call<MeResponse>('/me', { priority: 'high' }),
  // /me under /api/lb, where a browser sends a session cookie set on /api/lb; the response moves the cookie to /api
  carryMe: () => serverCall<MeResponse>(`${SERVER}/lb`, '/me', { priority: 'high' }),
  logout: () => call<void>('/auth/logout', { method: 'POST' }),
  // ends a curator's acting session and returns to their own
  endActing: () => call<void>('/auth/act/end', { method: 'POST' }),
  // the account's notifications, newest first; `before` is the previous page's `next`
  notifications: (before?: string) => call<NotificationsResponse>(`/notifications${query({ before })}`),
  // marks these read, or every one without ids
  readNotifications: (ids?: string[]) => call<void>('/notifications/read', { method: 'POST', json: ids ? { ids } : {} }),
  // accounts
  providers: () => call<ProvidersResponse>('/auth/providers'),
  // a full page load: the provider signs in and redirects the browser to `back` with ?signin=
  signInUrl: (provider: LoginProvider, back: string) => `${PLATFORM}/auth/oauth/${provider}/start${query({ return: back })}`,
  // deletes the account with its pins, saves, looks, presets and uploads; builds remain on their uids
  deleteAccount: () => call<{ ok: true }>('/account', { method: 'DELETE' }),
  removeLogin: (provider: LoginProvider) => call<void>(`/account/logins/${provider}`, { method: 'DELETE' }),
  unlinkUid: (uid: string) => call<void>(`/account/uids/${uid}`, { method: 'DELETE' }),
  // a profile's text and images
  putProfile: (body: ProfileDoc) => call<DocumentResponse<ProfileDoc>>('/players/me/documents/profile', { method: 'PUT', json: body }),
  // another of the account's documents, such as a feature's (the leaderboard's featured builds)
  putDocument: <T extends AnyDoc>(kind: DocumentKind, body: T) =>
    call<DocumentResponse<T>>(`/players/me/documents/${kind}`, { method: 'PUT', json: body }),
  // an image prepared by prepareImage
  upload: (purpose: MediaPurpose, image: Blob) => call<MediaItem>(`/media${query({ purpose })}`, { method: 'POST', body: image, headers: { 'Content-Type': image.type } }),
  linkedImage,
  myMedia: () => call<MediaListResponse>('/media'),
  // deletes one of the account's uploads, which removes it from its profile and looks
  deleteMedia: (id: string) => call<void>(`/media/${id}`, { method: 'DELETE' }),
  mediaUrl: (id: string) => `${PLATFORM}/media/${id}`,
  // people the account blocks, whose inbox items are hidden from it
  blocks: () => call<BlocksResponse>('/blocks'),
  // a player by uid or one of their builds
  block: (ref: string) => call<BlocksResponse>(`/blocks/${ref}`, { method: 'PUT' }),
  // a block by its id, or a ref to the person
  unblock: (ref: string) => call<BlocksResponse>(`/blocks/${ref}`, { method: 'DELETE' }),
  // sanctions on the viewer, and appeals
  sanctions: () => call<OwnSanctionsResponse>('/account/sanctions'),
  appeal: (sanctionId: string, body: string) => call<Appeal>(`/sanctions/${sanctionId}/appeal`, { method: 'POST', json: { body } }),

  // moderation, for staff
  staff: {
    sanction: (request: SanctionRequest) => call<Sanction>('/staff/sanctions', { method: 'POST', json: request }),
    // the address that starts acting as an account or uid, opened as a page (it passes cloudflare access first)
    act: (request: ActRequest) => call<ActResponse>('/staff/act', { method: 'POST', json: request }),
    lift: (id: string) => call<unknown>(`/staff/sanctions/${id}/lift`, { method: 'POST' }),
    appeals: (status: 'open' | 'upheld' | 'granted' = 'open') => call<StaffAppealsResponse>(`/staff/appeals${query({ status })}`),
    decide: (id: string, decision: AppealDecision) => call<unknown>(`/staff/appeals/${id}`, { method: 'POST', json: decision }),
    documents: (status: 'unreviewed' | 'reviewed' = 'unreviewed', cursor?: string) => call<StaffDocumentsResponse>(`/staff/documents${query({ status, cursor })}`),
    reviewed: (kind: string, ownerId: string, updatedAt: number) => call<unknown>(`/staff/documents/${kind}/${ownerId}/reviewed`, { method: 'POST', json: { updatedAt } }),
    clear: (kind: string, ownerId: string) => call<unknown>(`/staff/documents/${kind}/${ownerId}`, { method: 'DELETE' }),
    media: (status: 'pending' | 'approved' | 'rejected' = 'pending') => call<MediaListResponse>(`/staff/media${query({ status })}`),
    reviewMedia: (id: string, status: 'approved' | 'rejected') => call<MediaItem>(`/staff/media/${id}`, { method: 'POST', json: { status } }),
  },
}
