/*
  Author: Runor Ewhro
  description: byte encodings shared by every runtime: base64, base64url and gzip json.
*/

// string.fromCharCode accepts at most this many arguments, so long inputs are converted in slices
const CHUNK = 0x8000

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += CHUNK) binary += String.fromCharCode(...bytes.subarray(start, start + CHUNK))
  return btoa(binary)
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export const toBase64Url = (bytes: Uint8Array): string => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> =>
  fromBase64(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='))

export const textToBase64Url = (text: string): string => toBase64Url(new TextEncoder().encode(text))

export const textFromBase64Url = (text: string): string => new TextDecoder().decode(fromBase64Url(text))

export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function gunzipText(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

export const gzipJson = (value: unknown): Promise<Uint8Array> => gzipText(JSON.stringify(value))

export const gunzipJson = async <T>(bytes: ArrayBuffer | Uint8Array): Promise<T> => JSON.parse(await gunzipText(bytes)) as T
