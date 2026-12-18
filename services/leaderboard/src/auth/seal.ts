/*
  Author: Runor Ewhro
  description: seals short secrets stored in D1 (discord tokens) with AES-GCM under a per-purpose key derived from
               SESSION_KEY by HKDF. a sealed value is '<iv base64url>.<ciphertext base64url>'.
*/

import { fromBase64Url, toBase64Url } from '../shared/codec.ts'

const encoder = new TextEncoder()
const keys = new Map<string, Promise<CryptoKey>>()


// the AES key for one purpose, derived once per isolate
function keyFor(secret: string, purpose: string): Promise<CryptoKey> {
  const id = `${purpose}\u0000${secret}`
  let key = keys.get(id)
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']).then((base) =>
      crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(purpose) }, base,
        { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']))
    keys.set(id, key)
  }
  return key
}

export async function seal(secret: string, purpose: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(secret, purpose), encoder.encode(value))
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(sealed))}`
}

// the sealed value, or null when it was sealed under another key or purpose
export async function unseal(secret: string, purpose: string, sealed: string): Promise<string | null> {
  const [iv, data] = sealed.split('.')
  if (!iv || !data) return null
  try {
    const value = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv) }, await keyFor(secret, purpose), fromBase64Url(data))
    return new TextDecoder().decode(value)
  } catch {
    return null
  }
}
