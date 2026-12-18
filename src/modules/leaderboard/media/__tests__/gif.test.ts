/*
  Author: Runor Ewhro
  description: checks that an animated gif retains its frames and loop count without its metadata, and that still and
               damaged gifs return null.
*/

import { describe, expect, it } from 'vitest'
import { animatedGif, gifSize } from '../gif'

const chars = (text: string) => [...text].map((c) => c.charCodeAt(0))
// a 2x1 canvas with a two-colour table
const head = [...chars('GIF89a'), 2, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255]
const loop = [0x21, 0xff, 11, ...chars('NETSCAPE2.0'), 3, 1, 0, 0, 0]
const delay = [0x21, 0xf9, 4, 0, 10, 0, 0, 0]
const frame = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x44, 0x0a, 0]
// the same frame with its own colour table, whose bytes match block markers
const tabled = [0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0x80, 0x3b, 0x21, 0x2c, 0, 0, 0x3b, 2, 2, 0x44, 0x0a, 0]
const comment = [0x21, 0xfe, 4, ...chars('home'), 0]
const xmp = [0x21, 0xff, 11, ...chars('XMP DataXMP'), 3, 1, 2, 3, 0]
const gif = (...parts: number[][]) => new Uint8Array(parts.flat())

describe('animatedGif', () => {
  it('retains the frames and the loop, and drops the metadata', () => {
    const out = animatedGif(gif(head, loop, comment, delay, frame, xmp, delay, tabled, [0x3b], [1, 2, 3]))
    expect(out).toEqual(gif(head, loop, delay, frame, delay, tabled, [0x3b]))
    expect(gifSize(out!)).toEqual({ width: 2, height: 1 })
  })

  it('closes a gif whose encoder left the trailer out', () => {
    expect(animatedGif(gif(head, frame, frame))).toEqual(gif(head, frame, frame, [0x3b]))
  })

  it('returns null for still, truncated and other files', () => {
    expect(animatedGif(gif(head, frame, [0x3b]))).toBeNull()
    expect(animatedGif(gif(head, frame, frame.slice(0, 12)))).toBeNull()
    expect(animatedGif(new Uint8Array(chars('not a gif at all')))).toBeNull()
  })
})
