/*
  Author: Runor Ewhro
  description: a worker that re-encodes an animated picture (gif or webp) as an animated webp: ImageDecoder unpacks
               the frames, each is drawn at most `fit` on its longest side, and wasm-webp (libwebp) encodes them with
               their durations, lowering quality while the result is over `bytes`. a browser without frame decoding
               returns 'unsupported'.
*/

import { encodeAnimation } from 'wasm-webp'

export interface AnimatedAsk { data: ArrayBuffer; type: string; fit: number; bytes: number }
export type AnimatedAnswer = { blob: Blob } | { none: 'unsupported' | 'still' | 'large' } | { error: string }

const QUALITIES = [82, 72, 62, 50]
// the limit on decoded rgba bytes of all frames; above it they are drawn smaller
const FRAME_BUDGET = 192 << 20
// a shorter frame plays for the default duration, as in browsers
const MIN_FRAME_MS = 20
const DEFAULT_FRAME_MS = 100

async function convert({ data, type, fit, bytes }: AnimatedAsk): Promise<AnimatedAnswer> {
  if (typeof ImageDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined' || !await ImageDecoder.isTypeSupported(type)) {
    return { none: 'unsupported' }
  }
  const decoder = new ImageDecoder({ data, type })
  try {
    await decoder.tracks.ready
    await decoder.completed
    const track = decoder.tracks.selectedTrack
    const count = track?.frameCount ?? 0
    if (!track?.animated || count < 2) return { none: 'still' }
    const first = (await decoder.decode({ frameIndex: 0 })).image
    const side = { width: first.displayWidth, height: first.displayHeight }
    first.close()
    const scale = Math.min(1, fit / Math.max(side.width, side.height), Math.sqrt(FRAME_BUDGET / (count * side.width * side.height * 4)))
    const width = Math.max(1, Math.round(side.width * scale)), height = Math.max(1, Math.round(side.height * scale))
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
    if (!context) return { none: 'unsupported' }
    context.imageSmoothingQuality = 'high'
    const frames: Array<{ data: Uint8Array; duration: number }> = []
    for (let index = 0; index < count; index++) {
      const { image } = await decoder.decode({ frameIndex: index })
      context.clearRect(0, 0, width, height)
      context.drawImage(image, 0, 0, width, height)
      // a frame's duration is in microseconds
      const ms = Math.round((image.duration ?? 0) / 1000)
      image.close()
      frames.push({ data: new Uint8Array(context.getImageData(0, 0, width, height).data.buffer), duration: ms >= MIN_FRAME_MS ? ms : DEFAULT_FRAME_MS })
    }
    for (const quality of QUALITIES) {
      const out = await encodeAnimation(width, height, true, frames.map((frame) => ({ ...frame, config: { lossless: 0, quality } })))
      if (out && out.length <= bytes) return { blob: new Blob([out as Uint8Array<ArrayBuffer>], { type: 'image/webp' }) }
    }
    return { none: 'large' }
  } finally {
    decoder.close()
  }
}

self.onmessage = (event: MessageEvent<AnimatedAsk>) => {
  convert(event.data).then((answer) => self.postMessage(answer), (error: unknown) => self.postMessage({ error: String(error) } satisfies AnimatedAnswer))
}
