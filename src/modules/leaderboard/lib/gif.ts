/*
  Author: Runor Ewhro
  description: reads an animated gif without decoding it. redrawing on a canvas keeps only the first frame, so an
               animated gif is uploaded with its own frames, and the blocks that contain no picture (comments, and
               application data other than the loop count) are left out.
*/

const EXTENSION = 0x21, IMAGE = 0x2c, TRAILER = 0x3b
const COMMENT = 0xfe, APPLICATION = 0xff
// the application blocks that contain the loop count
const LOOP = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0'])

// the gif's bytes without its metadata when it has more than one frame; null for a still gif, another format or a
// damaged file
export function animatedGif(bytes: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))
  if (bytes.length < 13 || !/^GIF8[79]a$/.test(text(0, 6))) return null
  // a packed byte's colour table: none, or 2 to 256 colours of three bytes
  const table = (packed: number) => packed & 0x80 ? 3 * (2 << (packed & 7)) : 0
  // past a run of length-prefixed blocks and the empty one that ends it
  const past = (at: number) => {
    while (at < bytes.length && bytes[at]) at += bytes[at] + 1
    return at + 1
  }
  let at = 13 + table(bytes[10])
  const kept = [bytes.subarray(0, at)]
  let frames = 0
  // some encoders leave the trailer out, so the end of the file also ends the gif
  while (at < bytes.length && bytes[at] !== TRAILER) {
    const start = at
    let keep = true
    if (bytes[at] === IMAGE) {
      // the descriptor, its colour table, the code size, then the pixels
      at = past(at + 10 + table(bytes[at + 9]) + 1)
      frames += 1
    } else if (bytes[at] === EXTENSION) {
      const label = bytes[at + 1]
      keep = label !== COMMENT && (label !== APPLICATION || LOOP.has(text(at + 3, 11)))
      at = past(at + 2)
    } else return null
    if (at > bytes.length) return null
    if (keep) kept.push(bytes.subarray(start, at))
  }
  if (frames < 2) return null
  const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 1))
  let to = 0
  for (const part of kept) { out.set(part, to); to += part.length }
  out[to] = TRAILER
  return out
}

// the width and height in a gif's header
export const gifSize = (bytes: Uint8Array) => ({ width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) })
