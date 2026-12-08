/*
  Author: Runor Ewhro
  description: loads the stored prints cardText.ts compares echo panels with. they ship inside one lazy,
               content-hashed module, so the pictures and the list naming them always come from the same build.
*/

import { PRINT_PLACES, type CardLang, type Print, type PrintKind, type Prints } from '@/engine/echoParser/cardText'
import { loadImage } from '@/engine/echoParser/imageMatching'

let held: Promise<Prints> | null = null

// cut one kind's pictures from the column, starting at row `top`
function cutPrints(column: Uint8ClampedArray, columnWidth: number, top: number, kind: PrintKind,
  names: Array<[CardLang | null, string]>): Print[] {
  const { width, height } = PRINT_PLACES[kind]
  return names.map(([lang, text], index) => {
    const ink = new Float32Array(width * height)
    let energy = 0
    for (let i = 0; i < ink.length; i += 1) {
      const row = top + index * height + Math.floor(i / width)
      ink[i] = column[(row * columnWidth + (i % width)) * 4]
      energy += ink[i] * ink[i]
    }
    const scale = 1 / Math.sqrt(energy)
    for (let i = 0; i < ink.length; i += 1) ink[i] *= scale
    return { lang, text, ink }
  })
}

async function load(): Promise<Prints> {
  const { default: stored } = await import('@/engine/echoParser/cardText.generated.json')
  const image = await loadImage(stored.image)
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  const column = context.getImageData(0, 0, canvas.width, canvas.height).data
  canvas.width = 0

  // the kinds lie in the column in the list's own order
  const prints = {} as Prints
  let top = 0
  for (const [kind, names] of Object.entries(stored.prints) as Array<[PrintKind, Array<[CardLang | null, string]>]>) {
    prints[kind] = cutPrints(column, image.naturalWidth, top, kind, names)
    top += names.length * PRINT_PLACES[kind].height
  }
  return prints
}

// the stored prints, about a megabyte once unpacked, kept for the page's life
export function loadPrints(): Promise<Prints> {
  held ??= load().catch((error) => {
    held = null
    throw error
  })
  return held
}
