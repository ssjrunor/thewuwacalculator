/*
  Author: Runor Ewhro
  description: encodes and decodes compressed build and rotation data for sharing.
*/

import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import { originOf } from '@/app/property'

export const SHR_TOKEN_PREFIX = 'wwcalc:'
export const SHR_LINK_FRAG = '#r='
export const SHR_REMOTE_PARAM = 's'

// the rotation clip prefix, accepted alongside the shared one
const LEGACY_PREFIXES = ['wwcalc-rot:']

export function encShareText(payload: unknown): string {
  return SHR_TOKEN_PREFIX + compressToEncodedURIComponent(JSON.stringify(payload))
}

export function encShareLink(payload: unknown, path = '/modulation'): string {
  const token = compressToEncodedURIComponent(JSON.stringify(payload))
  return `${window.location.origin}${path}${SHR_LINK_FRAG}${token}`
}

// identify a bare remote share token by its UUID without hyphens
const REMOTE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,96}$/

function getUrlBase(): string {
  return typeof window === 'undefined' ? originOf('canonical') : window.location.origin
}

function getRemoteShareToken(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  try {
    const param = new URL(trimmed, getUrlBase()).searchParams.get(SHR_REMOTE_PARAM)
    if (param) return param
  } catch {
    // not a url; fall through to the bare-token check below
  }

  // a token pasted by itself resolves against the remote store directly
  return REMOTE_TOKEN_PATTERN.test(trimmed) ? trimmed : null
}

export interface RemoteShare {
  token: string
  url: string
}

export async function createRemoteShare(payload: unknown, path = '/modulation'): Promise<RemoteShare | null> {
  try {
    const response = await fetch('/api/shares', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })

    if (!response.ok || response.headers?.get('content-type')?.includes('html')) return null
    const parsed = await response.json() as { url?: unknown; token?: unknown }
    if (typeof parsed.token !== 'string') return null

    const url = typeof parsed.url === 'string'
      ? parsed.url
      : `${getUrlBase()}${path}?${SHR_REMOTE_PARAM}=${encodeURIComponent(parsed.token)}`
    return { token: parsed.token, url }
  } catch {
    return null
  }
}


// return JSON text for recognized imports or an empty string if decoding fails
export function decShareText(raw: string): string {
  const trimmed = raw.trim()

  const fragNdx = trimmed.indexOf(SHR_LINK_FRAG)
  if (fragNdx !== -1) {
    return decompressFromEncodedURIComponent(trimmed.slice(fragNdx + SHR_LINK_FRAG.length)) ?? ''
  }

  for (const prefix of [SHR_TOKEN_PREFIX, ...LEGACY_PREFIXES]) {
    if (trimmed.startsWith(prefix)) {
      return decompressFromEncodedURIComponent(trimmed.slice(prefix.length)) ?? ''
    }
  }

  if (trimmed && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    // accept an unprefixed token when it decodes to JSON
    const guessed = decompressFromEncodedURIComponent(trimmed)
    if (guessed && (guessed.startsWith('{') || guessed.startsWith('['))) {
      return guessed
    }
  }

  return trimmed
}

export async function resolveShareText(raw: string): Promise<string> {
  const token = getRemoteShareToken(raw)
  if (!token) {
    return decShareText(raw)
  }

  try {
    const response = await fetch(`/api/shares/${encodeURIComponent(token)}`, {
      headers: { Accept: 'application/json' },
    })
    // an spa fallback responds to unknown routes with index.html and a 200
    const isHtml = response.headers?.get('content-type')?.includes('html') ?? false
    return response.ok && !isHtml ? response.text() : ''
  } catch {
    return ''
  }
}
