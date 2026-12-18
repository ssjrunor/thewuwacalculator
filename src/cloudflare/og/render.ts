/*
  Author: Runor Ewhro
  description: renders a composed preview to a png: satori lays the card out as svg, and resvg rasterizes it, both as
               wasm passed to prepare(). characters missing from the app's fonts are drawn from noto subsets fetched
               from google fonts, and emoji from twemoji.
*/

import satori, { init as initLayout } from 'satori/standalone'
import { Resvg, initWasm } from '@resvg/resvg-wasm'
import { H, W, type OgNode } from './kit.ts'

type WasmInput = Parameters<typeof initLayout>[0]

export interface OgFont {
  name: string
  data: ArrayBuffer
  weight: 400 | 500 | 600 | 800
  style: 'normal' | 'italic'
}

// the fonts the cards use, served from /assets/og/fonts
export const OG_FONT_FILES: ReadonlyArray<Omit<OgFont, 'data'> & { file: string }> = [
  { name: 'Montserrat', weight: 800, style: 'normal', file: 'montserrat-800.ttf' },
  { name: 'Montserrat', weight: 500, style: 'italic', file: 'montserrat-500-italic.ttf' },
  { name: 'Mono', weight: 400, style: 'normal', file: 'oxygen-mono-400.ttf' },
  { name: 'Archivo', weight: 600, style: 'normal', file: 'archivo-600.ttf' },
  { name: 'Grade', weight: 400, style: 'normal', file: 'stormfaze-400.otf' },
  { name: 'Grade 200', weight: 400, style: 'normal', file: 'rubik-glitch-400.ttf' },
]

let ready: Promise<void> | null = null
export function prepare(layoutWasm: WasmInput, resvgWasm: Parameters<typeof initWasm>[0]): Promise<void> {
  ready ??= Promise.all([initLayout(layoutWasm), initWasm(resvgWasm)]).then(() => undefined)
  return ready
}

// satori groups characters by script, and each group loads its noto family; a family without the characters returns
// an error and is skipped. a run of han characters has several codes
const BY_SCRIPT: Record<string, string[]> = {
  math: ['Noto Sans Math'],
  symbol: ['Noto Sans Symbols 2', 'Noto Sans Symbols', 'Noto Sans Yi', 'Noto Sans Math'],
  'ja-JP': ['Noto Sans JP'], 'ko-KR': ['Noto Sans KR'], 'zh-CN': ['Noto Sans SC'], 'zh-TW': ['Noto Sans TC'], 'zh-HK': ['Noto Sans HK'],
  'th-TH': ['Noto Sans Thai'], 'bn-IN': ['Noto Sans Bengali'], 'ar-AR': ['Noto Sans Arabic'], 'he-IL': ['Noto Sans Hebrew'],
  'ta-IN': ['Noto Sans Tamil'], 'ml-IN': ['Noto Sans Malayalam'], 'te-IN': ['Noto Sans Telugu'], devanagari: ['Noto Sans Devanagari'],
  kannada: ['Noto Sans Kannada'], unknown: ['Noto Sans Lao', 'Noto Sans Yi', 'Noto Sans'],
}

// fetched font subsets, cached per isolate
const fetched = new Map<string, Promise<ArrayBuffer | null>>()
const remember = <T>(map: Map<string, T>, key: string, make: () => T): T => {
  if (!map.has(key)) {
    if (map.size > 400) map.delete(map.keys().next().value!)
    map.set(key, make())
  }
  return map.get(key)!
}

function googleFont(family: string, text: string): Promise<ArrayBuffer | null> {
  return remember(fetched, `${family}|${text}`, async () => {
    try {
      // an old browser's user agent, for which google fonts returns truetype, which satori reads
      const css = await fetch(`https://fonts.googleapis.com/css2?family=${family.replaceAll(' ', '+')}&text=${encodeURIComponent(text)}`, {
        headers: { 'user-agent': 'Mozilla/4.0' },
      })
      const url = css.ok ? (await css.text()).match(/src: url\((.+?)\)/)?.[1] : null
      const font = url ? await fetch(url) : null
      return font?.ok ? await font.arrayBuffer() : null
    } catch {
      return null
    }
  })
}

const emojiDrawn = new Map<string, Promise<string | null>>()
function emoji(segment: string): Promise<string | null> {
  // twemoji file names are an emoji's code points without the variation selector
  const code = [...segment].map((c) => c.codePointAt(0)!.toString(16)).filter((c) => c !== 'fe0f').join('-')
  return remember(emojiDrawn, code, async () => {
    try {
      const res = await fetch(`https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${code}.svg`)
      return res.ok ? `data:image/svg+xml;base64,${btoa(await res.text())}` : null
    } catch {
      return null
    }
  })
}

async function loadAdditionalAsset(code: string, segment: string) {
  if (code === 'emoji') return (await emoji(segment)) ?? ''
  const families = BY_SCRIPT[code.split('|').find((c) => BY_SCRIPT[c]) ?? ''] ?? []
  const fonts: OgFont[] = []
  for (const [family, data] of await Promise.all(families.map(async (family) => [family, await googleFont(family, segment)] as const))) {
    // a unique name per subset, because satori uses the first font of a name
    if (data) fonts.push({ name: `${family} ${code} ${segment}`, data, weight: 400, style: 'normal' })
  }
  return fonts
}

export async function renderPng(node: OgNode, fonts: OgFont[]): Promise<Uint8Array> {
  if (!ready) throw new Error('og renderer used before prepare()')
  await ready
  // satori takes a react element tree, which kit.h builds
  const svg = await satori(node as unknown as Parameters<typeof satori>[0], { width: W, height: H, fonts, loadAdditionalAsset })
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: W } })
  const image = resvg.render()
  const png = image.asPng()
  image.free()
  resvg.free()
  return png
}

// bytes as a data uri, in chunks that fit the argument limit
export function dataUri(bytes: ArrayBuffer | Uint8Array, mime: string): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ''
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000))
  return `data:${mime};base64,${btoa(binary)}`
}
