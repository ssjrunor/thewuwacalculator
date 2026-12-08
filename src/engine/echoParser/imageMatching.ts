/*
  Author: Runor Ewhro
  description: provides image matching helpers for echo and set icon
               recognition using canvas preprocessing, histograms, and
               pixel comparison.
*/

// compare echo icons using colour histograms and shape, and set icons using disc pixels

export interface ImageRegion {
  x: number
  y: number
  width: number
  height: number
}

// canvas utilities

function makeCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas.getContext('2d', { willReadFrequently: true })!
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

// preprocessing

// contrast raised 2.5 times around the middle
const STRETCHED = Uint8ClampedArray.from({ length: 256 }, (_, value) => (value - 128) * 2.5 + 128)

// mask near-black pixels, centre the brightness and stretch the contrast, so panel art and references compare on one
// scale. every step rounds to bytes, which a canvas round trip does too
function normalizeArt(d: Uint8ClampedArray): void {
  // a masked pixel has no colour, as on a canvas
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] < 40 && d[i + 1] < 40 && d[i + 2] < 40) d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0
  }

  let sum = 0
  let count = 0
  for (let i = 0; i < d.length; i += 4) {
    sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    count += 1
  }
  const adjustment = 128 - sum / count
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    if (lum > 0) {
      const factor = (lum + adjustment) / lum
      d[i] = Math.max(0, Math.min(255, d[i] * factor))
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] * factor))
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] * factor))
    }
  }

  for (let i = 0; i < d.length; i += 4) {
    d[i] = STRETCHED[d[i]]
    d[i + 1] = STRETCHED[d[i + 1]]
    d[i + 2] = STRETCHED[d[i + 2]]
  }
}

// echo comparison

const ECHO_W = 192
const ECHO_H = 182
const ECHO_PIXELS = ECHO_W * ECHO_H

// one normalized echo drawing with everything a comparison needs from it alone, so ranking a panel against the whole
// catalog measures each reference once
export interface EchoArt {
  pixels: Uint8ClampedArray
  // per pixel: 0 background, 1 art, 2 bright art
  ink: Uint8Array
  // the red, green and blue histograms over art pixels, interleaved
  histogram: Float64Array
  shape: { count: number; aspect: number; x: number; y: number; spread: number } | null
  // hue histogram, measured on the first agreement check
  hues?: number[]
}

function measureArt(pixels: Uint8ClampedArray): EchoArt {
  const ink = new Uint8Array(ECHO_PIXELS)
  const histogram = new Float64Array(256 * 3)
  let minX = ECHO_W
  let maxX = 0
  let minY = ECHO_H
  let maxY = 0
  let count = 0
  let sumX = 0
  let sumY = 0
  for (let y = 0, k = 0; y < ECHO_H; y += 1) {
    for (let x = 0; x < ECHO_W; x += 1, k += 1) {
      const i = k * 4
      if (!isArtPixel(pixels, i)) continue
      ink[k] = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3 > 150 ? 2 : 1
      count += 1
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      sumX += x
      sumY += y
      histogram[pixels[i] * 3] += 1
      histogram[pixels[i + 1] * 3 + 1] += 1
      histogram[pixels[i + 2] * 3 + 2] += 1
    }
  }
  if (count === 0) return { pixels, ink, histogram, shape: null }
  for (let i = 0; i < histogram.length; i += 1) histogram[i] /= count

  const centreX = sumX / count
  const centreY = sumY / count
  let spread = 0
  for (let y = 0, k = 0; y < ECHO_H; y += 1) {
    for (let x = 0; x < ECHO_W; x += 1, k += 1) {
      if (ink[k]) spread += Math.sqrt((x - centreX) ** 2 + (y - centreY) ** 2)
    }
  }
  return {
    pixels,
    ink,
    histogram,
    shape: { count, aspect: (maxX - minX + 1) / (maxY - minY + 1), x: centreX, y: centreY, spread: spread / count },
  }
}

// the card's own echo drawing, prepared as the references are
export function readEchoArt(srcCanvas: HTMLCanvasElement, region: ImageRegion): EchoArt {
  const pixels = srcCanvas.getContext('2d', { willReadFrequently: true })!
      .getImageData(region.x, region.y, ECHO_W, ECHO_H).data
  normalizeArt(pixels)
  return measureArt(pixels)
}

function compareShape({ shape: a }: EchoArt, { shape: b }: EchoArt): number {
  if (!a || !b) return 1.0
  const aspectDiff = Math.abs(a.aspect - b.aspect) / Math.max(a.aspect, b.aspect, 0.1)
  const compDiff = Math.abs(a.spread - b.spread) / Math.sqrt(ECHO_W * ECHO_W + ECHO_H * ECHO_H)
  const sizeDiff = Math.abs(a.count - b.count) / Math.max(a.count, b.count)
  const cxDiff = Math.abs(a.x - b.x) / ECHO_W
  const cyDiff = Math.abs(a.y - b.y) / ECHO_H

  const shape =
      aspectDiff * 0.25 +
      compDiff * 0.35 +
      sizeDiff * 0.25 +
      cxDiff * 0.075 +
      cyDiff * 0.075

  return shape * shape
}

// a pixel near the centre weighs up to twice one in a corner
const CENTRE_WEIGHT = Float64Array.from({ length: ECHO_PIXELS }, (_, k) => {
  const cX = ECHO_W / 2
  const cY = ECHO_H / 2
  const dist = Math.sqrt((k % ECHO_W - cX) ** 2 + (Math.floor(k / ECHO_W) - cY) ** 2)
  return 1.0 + (1.0 - dist / Math.sqrt(cX * cX + cY * cY))
})

function comparePixels(a: EchoArt, b: EchoArt): number {
  const dA = a.pixels
  const dB = b.pixels
  const inkA = a.ink
  const inkB = b.ink
  let diff = 0
  let validPixels = 0

  for (let k = 0; k < ECHO_PIXELS; k += 1) {
    const kindA = inkA[k]
    const kindB = inkB[k]
    if (kindA === 0 && kindB === 0) continue
    validPixels += 1
    if (kindA === 0 || kindB === 0) {
      diff += 5000
      continue
    }
    const i = k * 4
    const rD = dA[i] - dB[i]
    const gD = dA[i + 1] - dB[i + 1]
    const bD = dA[i + 2] - dB[i + 2]
    diff += (rD * rD + gD * gD + bD * bD) * CENTRE_WEIGHT[k] * (kindA === 2 || kindB === 2 ? 1.3 : 1.0)
  }

  return validPixels === 0 ? Infinity : diff / validPixels
}

// combine structural comparison using shape and pixel differences
function compareStructure(a: EchoArt, b: EchoArt): number {
  const shapeDiff = compareShape(a, b)
  if (shapeDiff > 0.3) return 50000 + shapeDiff * 100000
  return comparePixels(a, b) * 0.3 + shapeDiff * 20000 * 0.7
}

function compareHistogram(a: Float64Array, b: Float64Array): number {
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    const sum = a[i] + b[i]
    if (sum > 0) {
      const d = a[i] - b[i]
      diff += (d * d) / sum
    }
  }
  return diff
}

// preloading

// run a small batch of tasks to overlap decoding with network work
async function runPooled<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  const limit = Math.min(8, items.length)
  let cursor = 0

  await Promise.all(Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      await task(items[index])
    }
  }))
}

// load and measure echo references
export async function prldEchoMgs(
    echoMap: Record<string, string>,
    echoCache: Record<string, EchoArt>,
    onEach?: (done: number, total: number) => void,
): Promise<void> {
  const entries = Object.entries(echoMap).filter(([name]) => !echoCache[name])
  let done = 0

  await runPooled(entries, async ([name, url]) => {
    try {
      const img = await loadImage(url)
      const ctx = makeCanvas(ECHO_W, ECHO_H)
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, 0, 0, ECHO_W, ECHO_H)
      const pixels = ctx.getImageData(0, 0, ECHO_W, ECHO_H).data
      ctx.canvas.width = 0
      normalizeArt(pixels)
      echoCache[name] = measureArt(pixels)
    } catch {
      // skip failed image loads
    }

    done += 1
    onEach?.(done, entries.length)
  })
}

// crop the card and reference to the set icon's disc before comparing pixels
const GLYPH = 32

// include rows and columns above the disc brightness threshold
function discBounds(data: Uint8ClampedArray, width: number, height: number, byAlpha: boolean): ImageRegion | null {
  const lit = (index: number) => byAlpha
    ? data[index + 3] > 128
    : Math.max(data[index], data[index + 1], data[index + 2]) > 70
  const rows: number[] = []
  const columns: number[] = []
  for (let y = 0; y < height; y += 1) {
    let count = 0
    for (let x = 0; x < width; x += 1) if (lit((y * width + x) * 4)) count += 1
    if (count >= 3) rows.push(y)
  }
  for (let x = 0; x < width; x += 1) {
    let count = 0
    for (let y = 0; y < height; y += 1) if (lit((y * width + x) * 4)) count += 1
    if (count >= 3) columns.push(x)
  }
  if (rows.length < 8 || columns.length < 8) return null
  const top = rows[0]
  const left = columns[0]
  return { x: left, y: top, width: columns[columns.length - 1] - left + 1, height: rows[rows.length - 1] - top + 1 }
}

function glyphOf(source: CanvasImageSource & { width: number; height: number }, byAlpha: boolean): Float32Array | null {
  const ctx = makeCanvas(source.width, source.height)
  ctx.drawImage(source, 0, 0)
  const bounds = discBounds(ctx.getImageData(0, 0, source.width, source.height).data, source.width, source.height, byAlpha)
  if (!bounds) return null
  const out = makeCanvas(GLYPH, GLYPH)
  out.fillStyle = '#000'
  out.fillRect(0, 0, GLYPH, GLYPH)
  out.imageSmoothingQuality = 'high'
  out.drawImage(ctx.canvas, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, GLYPH, GLYPH)
  const data = out.getImageData(0, 0, GLYPH, GLYPH).data
  const glyph = new Float32Array(GLYPH * GLYPH * 3)
  for (let i = 0; i < GLYPH * GLYPH; i += 1) {
    glyph[i * 3] = data[i * 4]
    glyph[i * 3 + 1] = data[i * 4 + 1]
    glyph[i * 3 + 2] = data[i * 4 + 2]
  }
  return glyph
}

// use the minimum mean squared colour distance across one-pixel offsets
function cmprGlyphs(a: Float32Array, b: Float32Array): number {
  const r = GLYPH / 2 - 1
  let best = Infinity
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      let sum = 0
      let count = 0
      for (let y = 0; y < GLYPH; y += 1) {
        for (let x = 0; x < GLYPH; x += 1) {
          if ((x + 0.5 - GLYPH / 2) ** 2 + (y + 0.5 - GLYPH / 2) ** 2 > r * r) continue
          const sx = x + dx
          const sy = y + dy
          if (sx < 0 || sy < 0 || sx >= GLYPH || sy >= GLYPH) continue
          const ia = (y * GLYPH + x) * 3
          const ib = (sy * GLYPH + sx) * 3
          sum += (a[ia] - b[ib]) ** 2 + (a[ia + 1] - b[ib + 1]) ** 2 + (a[ia + 2] - b[ib + 2]) ** 2
          count += 1
        }
      }
      if (count > 0) best = Math.min(best, sum / count)
    }
  }
  return best
}

// cache each sonata icon before matching panels
export async function prldSetMgs(
    setMap: Record<string, string>,
    setCache: Record<string, Float32Array>,
    onEach?: (done: number, total: number) => void,
): Promise<void> {
  const entries = Object.entries(setMap).filter(([name]) => !setCache[name])
  let done = 0

  await runPooled(entries, async ([name, url]) => {
    try {
      const glyph = glyphOf(await loadImage(url), true)
      if (glyph) setCache[name] = glyph
    } catch {
      // skip failed image loads
    }

    done += 1
    onEach?.(done, entries.length)
  })
}

export interface SetMatch {
  name: string
  score: number
}

// rank all sonata icons by distance from the panel icon
export function rnkSets(
    srcCanvas: HTMLCanvasElement,
    setRegion: ImageRegion,
    setCache: Record<string, Float32Array>,
): SetMatch[] {
  const crop = makeCanvas(setRegion.width, setRegion.height)
  crop.drawImage(srcCanvas, setRegion.x, setRegion.y, setRegion.width, setRegion.height, 0, 0, setRegion.width, setRegion.height)
  const glyph = glyphOf(crop.canvas, false)
  crop.canvas.width = 0
  if (!glyph) return []
  return Object.entries(setCache)
      .map(([name, reference]) => ({ name, score: cmprGlyphs(glyph, reference) }))
      .sort((left, right) => left.score - right.score)
}

// echo matching

export interface EchoMatch {
  key: string
  score: number
}

// every candidate scored against the panel art, closest first
export function rnkEchoFrom(
    art: EchoArt,
    candidates: string[],
    echoCache: Record<string, EchoArt>,
): EchoMatch[] {
  const scored: EchoMatch[] = []
  for (const key of candidates) {
    const reference = echoCache[key]
    if (!reference) continue
    const structural = compareStructure(art, reference)
    const hist = compareHistogram(art.histogram, reference.histogram)
    scored.push({ key, score: structural * 0.5 + hist * 1000 * 0.5 })
  }

  return scored.sort((left, right) => left.score - right.score)
}

// weapon matching

export interface WeaponMatch {
  id: string
  score: number
}

// compare opaque weapon-icon pixels at the reference card position
export async function rnkWeapons(
    srcCanvas: HTMLCanvasElement,
    place: { x: number; y: number; size: number },
    weapons: { id: string; icon: string }[],
): Promise<WeaponMatch[]> {
  const pad = 2
  const span = place.size + pad * 2
  const source = makeCanvas(span, span)
  source.drawImage(srcCanvas, place.x - pad, place.y - pad, span, span, 0, 0, span, span)
  const card = source.getImageData(0, 0, span, span).data
  source.canvas.width = 0

  const scored: WeaponMatch[] = []
  await runPooled(weapons, async (weapon) => {
    let image: HTMLImageElement
    try {
      image = await loadImage(weapon.icon)
    } catch {
      return
    }
    const ctx = makeCanvas(place.size, place.size)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, place.size, place.size)
    const icon = ctx.getImageData(0, 0, place.size, place.size).data
    ctx.canvas.width = 0

    let best = Infinity
    for (let dy = -pad; dy <= pad; dy += 1) {
      for (let dx = -pad; dx <= pad; dx += 1) {
        let sum = 0
        let count = 0
        for (let y = 0; y < place.size; y += 2) {
          for (let x = 0; x < place.size; x += 2) {
            const i = (y * place.size + x) * 4
            if (icon[i + 3] < 230) continue
            const j = ((y + pad + dy) * span + x + pad + dx) * 4
            sum += (icon[i] - card[j]) ** 2 + (icon[i + 1] - card[j + 1]) ** 2 + (icon[i + 2] - card[j + 2]) ** 2
            count += 1
          }
        }
        if (count >= 50) best = Math.min(best, sum / count)
      }
    }
    if (Number.isFinite(best)) scored.push({ id: weapon.id, score: best })
  })

  return scored.sort((left, right) => left.score - right.score)
}

// how closely the panel art agrees with one reference, on scales comparable across cards (the ranking above is
// relative, so it always names a winner, even for an echo not in the catalog). lum and edge are masked correlations
// of brightness and of edges; hue correlates hue histograms, which separates same-silhouette recolours that
// brightness and edges cannot
export interface ArtAgreement {
  lum: number
  edge: number
  hue: number
}

// pixels darker than this, or transparent, are background in both crops
function isArtPixel(d: Uint8ClampedArray, i: number): boolean {
  return !(d[i + 3] < 10 || (d[i] < 30 && d[i + 1] < 30 && d[i + 2] < 30))
}

function luma(d: Uint8ClampedArray, i: number): number {
  return 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
}

// pearson correlation; too few shared pixels reads as no agreement
function correlate(a: ArrayLike<number>, b: ArrayLike<number>, n: number, minCount = 50): number {
  if (n < minCount) return 0
  let sa = 0
  let sb = 0
  for (let k = 0; k < n; k += 1) {
    sa += a[k]
    sb += b[k]
  }
  const ma = sa / n
  const mb = sb / n
  let ab = 0
  let aa = 0
  let bb = 0
  for (let k = 0; k < n; k += 1) {
    ab += (a[k] - ma) * (b[k] - mb)
    aa += (a[k] - ma) ** 2
    bb += (b[k] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}

const HUE_BINS = 36

// hue bins over saturated, lit pixels
function hueBins(d: Uint8ClampedArray): number[] {
  const bins = new Array<number>(HUE_BINS).fill(0)
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 10) continue
    const r = d[i] / 255
    const g = d[i + 1] / 255
    const b = d[i + 2] / 255
    const max = Math.max(r, g, b)
    const chroma = max - Math.min(r, g, b)
    if (max < 0.235 || chroma / max < 0.31) continue
    let h = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
    if (h < 0) h += 6
    bins[Math.min(HUE_BINS - 1, Math.floor(h * 6))] += 1
  }
  return bins
}

// reused between comparisons, which never overlap
const agreementScratch = Array.from({ length: 4 }, () => new Float64Array(ECHO_PIXELS))

function edgeAt(d: Uint8ClampedArray, i: number, row: number): number {
  const dx = luma(d, i + 4) - luma(d, i - 4)
  const dy = luma(d, i + row) - luma(d, i - row)
  return Math.sqrt(dx * dx + dy * dy)
}

export function cmprEchoArt(art: EchoArt, reference: EchoArt): ArtAgreement {
  const a = art.pixels
  const b = reference.pixels

  const row = ECHO_W * 4
  const [lumA, lumB, edgeA, edgeB] = agreementScratch
  let shared = 0
  let either = 0
  for (let y = 1; y < ECHO_H - 1; y += 1) {
    for (let x = 1; x < ECHO_W - 1; x += 1) {
      const k = y * ECHO_W + x
      const inA = art.ink[k] !== 0
      const inB = reference.ink[k] !== 0
      if (!inA && !inB) continue
      const i = k * 4
      if (inA && inB) {
        lumA[shared] = luma(a, i)
        lumB[shared] = luma(b, i)
        shared += 1
      }
      edgeA[either] = edgeAt(a, i, row)
      edgeB[either] = edgeAt(b, i, row)
      either += 1
    }
  }
  return {
    lum: correlate(lumA, lumB, shared),
    edge: correlate(edgeA, edgeB, either),
    hue: correlate(art.hues ??= hueBins(a), reference.hues ??= hueBins(b), HUE_BINS, 2),
  }
}
