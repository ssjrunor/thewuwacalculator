/*
  Author: Runor Ewhro
  description: prepares uploaded images at the requested size and orientation.
*/

import type { MediaPurpose } from '@/domain/app/api'
import { MEDIA_LIMITS, megabytes } from '@/domain/app/media'
import { animatedGif, gifSize } from './gif'
import { animatedWebp } from './animatedWebp'

// file size limit before compression
const PICK_MAX_BYTES = 40 << 20
// file picker types: any format the browser can draw, since all but animated gifs are re-encoded
export const PICK_TYPES = 'image/png,image/jpeg,image/webp,image/gif,image/avif'

const QUALITIES = [0.88, 0.8, 0.7, 0.6]

// an image preparation error, with its message for the user
export class PrepareError extends Error {
  override name = 'PrepareError'
}

const encode = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))

// encode animated GIF and WebP uploads as WebP and fall back to the first frame without a frame decoder
async function prepareAnimated(file: File, purpose: MediaPurpose): Promise<Blob | null> {
  if (file.type !== 'image/gif' && file.type !== 'image/webp') return null
  // detect a still gif from its blocks, without starting the converter
  const gif = file.type === 'image/gif' ? animatedGif(new Uint8Array(await file.arrayBuffer())) : null
  if (file.type === 'image/gif' && !gif) return null
  const limit = MEDIA_LIMITS[purpose]
  const answer = await animatedWebp(file, limit.fit, limit.bytes)
  // use the original gif when it is smaller and within the limits, as with flat drawn art
  const kept = gif && gif.length <= limit.bytes && Math.max(...Object.values(gifSize(gif))) <= limit.side ? new Blob([gif], { type: 'image/gif' }) : null
  if ('blob' in answer) return kept && kept.size < answer.blob.size ? kept : answer.blob
  if ('none' in answer && answer.none === 'large') throw new PrepareError(`that animation is still over ${megabytes(purpose)} MB after shrinking`)
  return null
}

// the image, scaled to fit and re-encoded for upload; throws a PrepareError when it cannot be
export async function prepareImage(file: File, purpose: MediaPurpose): Promise<Blob> {
  const limit = MEDIA_LIMITS[purpose]
  if (file.size > PICK_MAX_BYTES) throw new PrepareError(`image is over ${PICK_MAX_BYTES >> 20} MB`)
  const animated = limit.animated ? await prepareAnimated(file, purpose) : null
  if (animated) return animated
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
      // browsers without webp encoding return png, so fall back to the smaller jpeg
      let blob = await encode(canvas, 'image/webp', quality)
      if (blob && blob.type !== 'image/webp') blob = await encode(canvas, 'image/jpeg', quality)
      if (blob && blob.size <= limit.bytes) return blob
    }
    throw new PrepareError(`still over ${megabytes(purpose)} MB even after shrinking`)
  } finally {
    bitmap.close()
  }
}
