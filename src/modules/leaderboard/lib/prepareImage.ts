/*
  Author: Runor Ewhro
  description: prepares a picked image for upload. it is drawn whole (uncropped,
               since every surface crops it differently) at most `fit` on its
               longest side, rotated upright from its camera orientation, and
               saved as webp, which strips all non-pixel data (including a phone
               photo's location). quality steps down only while the result
               exceeds the purpose's byte cap. an animated gif for a profile
               skips all of this and keeps its frames (gif.ts).
*/

import type { MediaPurpose } from '@/domain/leaderboard/api'
import { MEDIA_LIMITS, megabytes } from '@/domain/leaderboard/media'
import { animatedGif, gifSize } from './gif'

// the largest picked file the app will try to read; it is made small before it is sent
export const PICK_MAX_BYTES = 40 << 20
// file picker types: any format the browser can draw, since all but animated gifs are re-encoded
export const PICK_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif'

const QUALITIES = [0.88, 0.8, 0.7, 0.6]

// why an image could not be readied, said for the person
export class PrepareError extends Error {
  override name = 'PrepareError'
}

const encode = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))

// an animated gif's own frames, within the purpose's limits; null when the file is not one
async function prepareGif(file: File, purpose: MediaPurpose): Promise<Blob | null> {
  if (file.type !== 'image/gif') return null
  const gif = animatedGif(new Uint8Array(await file.arrayBuffer()))
  if (!gif) return null
  const limit = MEDIA_LIMITS[purpose]
  const { width, height } = gifSize(gif)
  if (Math.max(width, height) > limit.side) throw new PrepareError(`that GIF is over ${limit.side}px`)
  if (gif.length > limit.bytes) throw new PrepareError(`GIFs can't be shrunk here, and this one's over ${megabytes(purpose)} MB`)
  return new Blob([gif], { type: 'image/gif' })
}

// the image, scaled to fit and re-encoded, ready to upload; a PrepareError says why when it cannot be
export async function prepareImage(file: File, purpose: MediaPurpose): Promise<Blob> {
  const limit = MEDIA_LIMITS[purpose]
  if (file.size > PICK_MAX_BYTES) throw new PrepareError(`image is over ${PICK_MAX_BYTES >> 20} MB`)
  const gif = limit.animated ? await prepareGif(file, purpose) : null
  if (gif) return gif
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new PrepareError('only PNG, JPEG or WebP here')
  }
  try {
    const scale = Math.min(1, limit.fit / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new PrepareError("this browser couldn't prepare the image")
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    for (const quality of QUALITIES) {
      // browsers without webp encoding return png, and jpeg is the smaller fallback then
      let blob = await encode(canvas, 'image/webp', quality)
      if (blob && blob.type !== 'image/webp') blob = await encode(canvas, 'image/jpeg', quality)
      if (blob && blob.size <= limit.bytes) return blob
    }
    throw new PrepareError(`still over ${megabytes(purpose)} MB even after shrinking`)
  } finally {
    bitmap.close()
  }
}
