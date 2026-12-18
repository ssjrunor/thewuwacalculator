/*
  Author: Runor Ewhro
  description: the shared parts of the link previews: an element builder for satori, dark theme tokens, the header's
               mark, grade ink and truncated figures. it imports only files without @ alias imports, because the site
               worker and the build (tools/og) both load it.
*/

import { gradeForPercent } from '../../domain/evaluation/grades.ts'
import { getBuildEvaluationTone } from '../../domain/evaluation/buildPresentation.ts'

export interface OgNode {
  type: string
  props: { style?: Record<string, unknown>; children?: unknown; src?: string }
}

type Child = OgNode | string | number | null | undefined | false

// a style without its unset entries, because satori reads every key
const set = (style: Record<string, unknown>) => Object.fromEntries(Object.entries(style).filter(([, value]) => value !== undefined))

// satori requires every box to be a flex box; images have only their given style
export const h = (type: string, style: Record<string, unknown> = {}, ...children: Array<Child | Child[]>): OgNode => ({
  type,
  props: { style: set({ display: 'flex', ...style }), children: children.flat().filter((c) => c != null && c !== false) },
})
export const img = (src: string, style: Record<string, unknown>): OgNode => ({ type: 'img', props: { src, style: set(style) } })

export const W = 1200
export const H = 630

// the app's dark theme
export const BG = '#131922'
export const TEXT = '#dddddd'
export const MUTED = '#a3abb5'
export const LINE = 'rgba(255,255,255,0.10)'
// the header mark's colour (--live)
export const LIVE = '#20bfb9'

const rgb = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
// `a` mixed over `b`, with p the share of `a`
export function mix(a: string, b: string, p: number): string {
  const [x, y] = [rgb(a), rgb(b)]
  return `rgb(${x.map((v, i) => Math.round(v * p + y[i] * (1 - p))).join(',')})`
}
export const alpha = (color: string, a: number) => `rgba(${rgb(color).join(',')},${a})`
export const isHex = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

// sim values are truncated for display
export const truncTo = (value: number, digits: number) => Math.trunc(value * 10 ** digits) / 10 ** digits
export const whole = (value: number) => truncTo(value, 0).toLocaleString('en-US')
export const tenths = (value: number) => truncTo(value, 1).toFixed(1)

export const gradeOf = gradeForPercent
// a score's grade colour, matching the app's grade chips
export function gradeInk(score: number) {
  const tone = getBuildEvaluationTone(score)
  return { color: tone.color, ink: mix(tone.color, TEXT, tone.score / 100) }
}

// the display font, for titles and figures
export const display = (size: number, color = TEXT, extra: Record<string, unknown> = {}) =>
  ({ fontFamily: 'Montserrat', fontWeight: 800, fontSize: size, color, letterSpacing: -0.03 * size, lineHeight: 1.06, ...extra })
// the data font, for labels and dates
export const mono = (size: number, color = MUTED, extra: Record<string, unknown> = {}) =>
  ({ fontFamily: 'Mono', fontSize: size, color, ...extra })
export const prose = (size: number, extra: Record<string, unknown> = {}) =>
  ({ fontFamily: 'Montserrat', fontStyle: 'italic', fontWeight: 500, fontSize: size, color: mix(TEXT, BG, 0.8), lineHeight: 1.4, ...extra })

export const tag = (text: string, color: string, size = 20) => h('div', {
  padding: `${size * 0.3}px ${size * 0.55}px`, borderRadius: size * 0.35, background: alpha(color, 0.18), color,
  fontFamily: 'Mono', fontSize: size, letterSpacing: size * 0.08,
}, text)

// the app's colours for a grade; a full 200% uses the glitch style
const graded = (score: number, size: number, color: string) => ({
  fontFamily: Math.floor(score) === 200 ? 'Grade 200' : 'Grade',
  fontWeight: 400, fontSize: size, color, letterSpacing: -0.02 * size, lineHeight: 1.06,
})

// a score's grade letters on their tint
export const gradeTag = (score: number, size = 20) => {
  const { color } = gradeInk(score)
  return h('div', {
    padding: `${size * 0.3}px ${size * 0.55}px`, borderRadius: size * 0.35, background: alpha(color, 0.18), ...graded(score, size, color),
  }, gradeOf(score))
}

// a score with a percent sign, in its grade's colour
export const scoreFigure = (score: number, size: number) =>
  h('div', { alignItems: 'baseline', ...graded(score, size, gradeInk(score).ink) }, tenths(score), h('span', { fontSize: size * 0.5 }, '%'))

// the header's mark: the app's glyph and name
const MARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 490 372"><g fill="currentColor"><path d="M 316 3 C 314.83 -0.17, 296 4.5, 287 6 C 278 7.5, 272.17 8.83, 262 12 C 251.83 15.17, 236.33 20.5, 226 25 C 215.67 29.5, 207.83 34.17, 200 39 C 192.17 43.83, 187 47.33, 179 54 C 171 60.67, 160.67 70.17, 152 79 C 143.33 87.83, 138.83 92.83, 127 107 C 115.17 121.17, 91.5 151.83, 81 164 C 70.5 176.17, 68.5 176.33, 64 180 C 59.5 183.67, 57.83 184.33, 54 186 C 50.17 187.67, 45.83 189, 41 190 C 36.17 191, 31.33 191.83, 25 192 C 18.67 192.17, 3.17 188.83, 3 191 C 2.83 193.17, 16.83 201.33, 24 205 C 31.17 208.67, 38.5 211.5, 46 213 C 53.5 214.5, 62 214.33, 69 214 C 76 213.67, 83.5 212, 88 211 C 92.5 210, 90.67 211.17, 96 208 C 101.33 204.83, 104.33 207, 120 192 C 135.67 177, 176.33 131.5, 190 118 C 203.67 104.5, 197.5 112, 202 111 C 206.5 110, 213.5 111.33, 217 112 C 220.5 112.67, 220.17 112.67, 223 115 C 225.83 117.33, 227.83 117.67, 234 126 C 240.17 134.33, 254.67 156.33, 260 165 C 265.33 173.67, 266.67 182.17, 266 178 C 265.33 173.83, 257.67 151.33, 256 140 C 254.33 128.67, 255.5 117.67, 256 110 C 256.5 102.33, 257.33 100.17, 259 94 C 260.67 87.83, 263 80.5, 266 73 C 269 65.5, 272.33 57, 277 49 C 281.67 41, 287.5 32.67, 294 25 C 300.5 17.33, 317.17 6.17, 316 3 Z"/><path d="M 484 125 C 483.17 122.83, 464.17 116.83, 455 115 C 445.83 113.17, 438 113, 429 114 C 420 115, 409 118.17, 401 121 C 393 123.83, 388.33 126.33, 381 131 C 373.67 135.67, 363.5 143.5, 357 149 C 350.5 154.5, 350.67 153.83, 342 164 C 333.33 174.17, 316.33 195.17, 305 210 C 293.67 224.83, 281.5 243.33, 274 253 C 266.5 262.67, 264.83 271.33, 260 268 C 255.17 264.67, 249.5 241.67, 245 233 C 240.5 224.33, 238.17 221.83, 233 216 C 227.83 210.17, 221.17 203.17, 214 198 C 206.83 192.83, 191.67 184.83, 190 185 C 188.33 185.17, 199.5 192, 204 199 C 208.5 206, 213.33 216.83, 217 227 C 220.67 237.17, 224.33 248.83, 226 260 C 227.67 271.17, 230.83 286.17, 227 294 C 223.17 301.83, 211.67 303.67, 203 307 C 194.33 310.33, 184.33 313.33, 175 314 C 165.67 314.67, 156.5 313.67, 147 311 C 137.5 308.33, 118 295.17, 118 298 C 118 300.83, 137.5 320, 147 328 C 156.5 336, 165.5 341.83, 175 346 C 184.5 350.17, 195.83 352.17, 204 353 C 212.17 353.83, 218 352.17, 224 351 C 230 349.83, 232.17 350, 240 346 C 247.83 342, 261.67 334.17, 271 327 C 280.33 319.83, 283.83 317.33, 296 303 C 308.17 288.67, 329.33 261, 344 241 C 358.67 221, 373 197.33, 384 183 C 395 168.67, 400.33 163.17, 410 155 C 419.67 146.83, 433.67 138.5, 442 134 C 450.33 129.5, 453 129.5, 460 128 C 467 126.5, 484.83 127.17, 484 125 Z"/><path d="M 442 170 C 439 171, 431.83 178.67, 425 186 C 418.17 193.33, 407.5 206, 401 214 C 394.5 222, 392.5 226, 386 234 C 379.5 242, 369.67 252.5, 362 262 C 354.33 271.5, 348.83 280, 340 291 C 331.17 302, 317.67 318.33, 309 328 C 300.33 337.67, 294 343.5, 288 349 C 282 354.5, 276.83 358.17, 273 361 C 269.17 363.83, 260.67 366, 265 366 C 269.33 366, 291.33 362.5, 299 361 C 306.67 359.5, 308.5 357.67, 311 357 C 313.5 356.33, 311.17 358, 314 357 C 316.83 356, 325.33 352, 328 351 C 330.67 350, 326.17 352.83, 330 351 C 333.83 349.17, 345.5 343.17, 351 340 C 356.5 336.83, 358.67 335.17, 363 332 C 367.33 328.83, 371.67 325.67, 377 321 C 382.33 316.33, 390 309.17, 395 304 C 400 298.83, 402.17 296.67, 407 290 C 411.83 283.33, 419.17 272.67, 424 264 C 428.83 255.33, 433.83 243.33, 436 238 C 438.17 232.67, 436.33 234.17, 437 232 C 437.67 229.83, 439.17 228.17, 440 225 C 440.83 221.83, 441.5 215.17, 442 213 C 442.5 210.83, 442.83 213, 443 212 C 443.17 211, 442.83 208, 443 207 C 443.17 206, 443.83 210.33, 444 206 C 444.17 201.67, 444.17 185.33, 444 181 C 443.83 176.67, 443.33 181.83, 443 180 C 442.67 178.17, 445 169, 442 170 Z"/></g></svg>'.replace('currentColor', LIVE)
const MARK = `data:image/svg+xml;base64,${btoa(MARK_SVG)}`
export const brand = (size = 28) => h('div', { alignItems: 'center', gap: size * 0.55 },
  img(MARK, { width: size * 1.55, height: size * 1.55 * 372 / 490 }),
  h('div', { fontFamily: 'Archivo', fontWeight: 600, fontSize: size, letterSpacing: -0.005 * size, color: TEXT },
    h('span', { color: mix(TEXT, BG, 0.46) }, 'the'), 'wuwa', h('span', { color: mix(TEXT, BG, 0.46) }, 'calculator')))

export const layer = (style: Record<string, unknown>, ...children: Child[]) =>
  h('div', { position: 'absolute', left: 0, top: 0, width: W, height: H, ...style }, ...children)
// unclipped, because the picture's frame cuts it to the card and nested clips break in resvg (see art)
export const page = (...children: Child[]) => h('div', { width: W, height: H, position: 'relative', background: BG }, ...children)

// the art's size and the head's position in it, as fractions (boardArt.generated.json: [width, height, x, y, ...])
export type ArtPoint = readonly number[]

// a scene cropped to a box with the head at `aim` (fractions of the box), always covering it; the source is 1400 wide
// (tools/og)
export function art(src: string, point: ArtPoint, box: { x?: number; y?: number; w: number; h: number }, aim: { x: number; y: number }, zoom = 1): OgNode {
  const [w0, h0, hx, hy] = point
  const w = 1400
  const tall = Math.round(h0 * 1400 / w0)
  const k = Math.max(box.w / w, box.h / tall) * zoom
  const sw = w * k
  const sh = tall * k
  const left = Math.min(0, Math.max(box.w - sw, aim.x * box.w - hx * sw))
  const top = Math.min(0, Math.max(box.h - sh, aim.y * box.h - hy * sh))
  // a box of the card's size is cut by the picture's frame, because resvg truncates a picture taller than about its
  // width under a nested mask (phoebe's and carlotta's art)
  const whole = box.w === W && box.h === H && !box.x && !box.y
  return h('div', { position: 'absolute', left: box.x ?? 0, top: box.y ?? 0, width: box.w, height: box.h, ...(whole ? {} : { overflow: 'hidden' }) },
    img(src, { position: 'absolute', left, top, width: sw, height: sh }))
}

// a round picture, or the name's first letter when there is none
export function face(src: string | null, size: number, color: string, name = '', ring: string | null = null): OgNode {
  if (src) return img(src, { width: size, height: size, borderRadius: '50%', ...(ring ? { border: `3px solid ${ring}` } : {}) })
  return h('div', {
    width: size, height: size, borderRadius: '50%', alignItems: 'center', justifyContent: 'center',
    background: mix(color, BG, 0.14), border: `2px solid ${color}`, ...display(size * 0.45, mix(color, TEXT, 0.6)),
  }, [...name.trim()][0]?.toUpperCase() ?? '?')
}

// a name's size: the largest that fits the box on one line, estimated from its characters (script and symbol letters
// are about 0.44 em each), and at least 60% of the largest
export const fitSize = (max: number, width: number, text: string) =>
  Math.round(Math.max(max * 0.6, Math.min(max, width / (0.44 * Math.max(1, [...text].length)))))

// the png or jpeg copy of a game picture (tools/og/writeOgAssets.mjs), because satori does not read webp
export const ogArtPath = (gamePath: string) => gamePath
  .replace(/^\/assets\/game\//, '/assets/og/game/')
  .replace(/-scene\.webp$/, '-scene.jpg')
  .replace(/\.webp$/, '.png')
