/*
  Author: Runor Ewhro
  description: fetches a card image from kuro server-side (kuro sends no cors headers), refusing redirects, non-200
               responses, oversize bodies, bytes that are not a jpeg or png, and responses without a last-modified
               date.
*/

import { imageTypeOf } from '../shared/imageBytes.ts'

export type CardFetchErrorCode = 'fetch_failed' | 'too_large' | 'bad_image'

export class CardFetchError extends Error {
  readonly code: CardFetchErrorCode

  constructor(code: CardFetchErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CardFetchError'
    this.code = code
  }
}

export type CardContentType = 'image/jpeg' | 'image/png'

export interface FetchedCard {
  bytes: Uint8Array<ArrayBuffer>
  contentType: CardContentType
  byteSize: number
  // epoch milliseconds from the last-modified header: when kuro first drew this exact build. kuro reuses the file for
  // an unchanged build, so the command may have run later
  lastModified: number
}

export interface CardFetchOptions {
  maxBytes: number
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

const DEFAULT_TIMEOUT_MS = 8000

// whether the bytes are a jpeg or a png
export function sniffImageType(bytes: Uint8Array): CardContentType | null {
  const type = imageTypeOf(bytes)
  return type === 'image/jpeg' || type === 'image/png' ? type : null
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new CardFetchError('too_large', `this card is over ${maxBytes} bytes`)
  }
  if (!response.body) throw new CardFetchError('fetch_failed', 'Kuro sent an empty image, weird')

  // the streamed byte count enforces the cap when Content-Length is missing or understates the body
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new CardFetchError('too_large', `this card is over ${maxBytes} bytes`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// fetches an address accepted by parseCardInput
export async function fetchCard(url: string, options: CardFetchOptions): Promise<FetchedCard> {
  const { maxBytes, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch } = options
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'image/jpeg, image/png' },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new CardFetchError('fetch_failed', "couldn't download the card", { cause: error })
  }

  if (response.status !== 200) {
    await response.body?.cancel()
    throw new CardFetchError('fetch_failed', "Kuro couldn't send this card", { cause: new Error(`Kuro returned HTTP ${response.status}`) })
  }

  const lastModified = Date.parse(response.headers.get('last-modified') ?? '')
  if (!Number.isFinite(lastModified)) {
    await response.body?.cancel()
    throw new CardFetchError('fetch_failed', "Kuro didn't say how old this card is")
  }

  const bytes = await readCapped(response, maxBytes)
  // identify the image from its signature bytes; the Content-Type header is ignored
  const contentType = sniffImageType(bytes)
  if (!contentType) throw new CardFetchError('bad_image', "that link isn't a card image")

  return { bytes, contentType, byteSize: bytes.byteLength, lastModified }
}
