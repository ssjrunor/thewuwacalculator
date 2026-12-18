/*
  Author: Runor Ewhro
  description: reads an image's type and pixel size from its bytes without decoding it, for cards (jpeg or png) and
               media uploads (also webp and gif).
*/

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

// the image type the bytes encode, or null
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  const starts = (...sig: number[]) => sig.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x52, 0x49, 0x46, 0x46) && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp'
  if (starts(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif'
  return null
}

// width and height from the image's header, or null when it has none
export function imageSize(bytes: Uint8Array, type: ImageType): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fits = (end: number) => end <= bytes.length
  const tag = (at: number) => String.fromCharCode(...bytes.slice(at, at + 4))
  if (type === 'image/png') {
    // the first chunk is IHDR: width and height, big-endian
    return fits(24) && tag(12) === 'IHDR' ? { width: view.getUint32(16), height: view.getUint32(20) } : null
  }
  // the canvas size follows the signature, little-endian
  if (type === 'image/gif') return fits(10) ? { width: view.getUint16(6, true), height: view.getUint16(8, true) } : null
  if (type === 'image/webp') {
    const chunk = tag(12)
    // lossy: a 14-bit width and height after the frame's start code
    if (chunk === 'VP8 ' && fits(30)) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
    // lossless: 14-bit width-1 and height-1, packed after the signature byte
    if (chunk === 'VP8L' && fits(25)) {
      const bits = view.getUint32(21, true)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    // extended: 24-bit canvas width-1 and height-1
    if (chunk === 'VP8X' && fits(30)) {
      const u24 = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)
      return { width: u24(24) + 1, height: u24(27) + 1 }
    }
    return null
  }
  // jpeg: walk the segments to the frame header (any SOF marker except DHT, JPG and DAC)
  let at = 2
  while (fits(at + 9)) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1]
    if (marker === 0xff) { at += 1; continue }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
    }
    if (marker === 0xd9 || marker === 0xda) return null
    at += 2 + view.getUint16(at + 2)
  }
  return null
}
