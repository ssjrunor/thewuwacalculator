/*
  Author: Runor Ewhro
  description: sha-256 of bytes (card images, ruleset and benchmark files) and keyed hashes of normalized card links.
*/

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  return [...(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const sha256 = async (bytes: Uint8Array<ArrayBuffer> | ArrayBuffer): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))

export const sha256Hex = async (bytes: Uint8Array<ArrayBuffer> | ArrayBuffer): Promise<string> => toHex(await sha256(bytes))

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const encoder = new TextEncoder()
  const cryptoKey = await crypto.subtle.importKey(
    'raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  return toHex(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message)))
}

// hash of the normalized kuro address (parseCardInput output), keyed by LINK_HASH_KEY, equal for a card's link, proxy
// link and file name
export function linkHash(key: string, normalizedUrl: string): Promise<string> {
  return hmacSha256Hex(key, normalizedUrl)
}

// the link hash of an uploaded image: a keyed hash of its bytes, prefixed to stay distinct from address hashes
export function uploadHash(key: string, imageSha256: string): Promise<string> {
  return hmacSha256Hex(key, `upload:${imageSha256}`)
}
