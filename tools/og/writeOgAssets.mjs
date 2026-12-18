/*
  Author: Runor Ewhro
  description: writes the build-time assets of the composed link previews (src/cloudflare/og): png or jpeg copies of
               the game art in dist/assets/og/game, because satori does not read webp, and the docs and changelog
               pictures. copies are cached in node_modules/.cache/og and redone when their source changes.
*/

import fs from 'node:fs'
import path from 'node:path'
import { prepare, renderPng, OG_FONT_FILES } from '../../src/cloudflare/og/render.ts'
import { changelogCard, docsCard } from '../../src/cloudflare/og/cards.ts'
import { ogArtPath } from '../../src/cloudflare/og/kit.ts'

// how each folder is copied: scenes at the 1400 width they are drawn at (kit.art), the rest at the largest size a
// card draws them
const ART = [
  { dir: 'resonators/art', match: /-scene\.webp$/, format: 'jpeg', width: 1400 },
  { dir: 'resonators/profiles', match: /\.webp$/, format: 'png', width: 160 },
  { dir: 'weapons/icons', match: /\.webp$/, format: 'png', width: 128 },
  { dir: 'sonata/icons', match: /\.webp$/, format: 'png', width: 96 },
  { dir: 'attributes/icons', match: /\.webp$/, format: 'png', width: 96 },
]

async function copyArt(root, distDir) {
  const { default: sharp } = await import('sharp')
  const cacheDir = path.join(root, 'node_modules/.cache/og')
  let made = 0
  let kept = 0
  for (const group of ART) {
    const from = path.join(root, 'public/assets/game', group.dir)
    if (!fs.existsSync(from)) continue
    for (const name of fs.readdirSync(from).filter((file) => group.match.test(file))) {
      const source = path.join(from, name)
      const out = ogArtPath(`/assets/game/${group.dir}/${name}`)
      const cached = path.join(cacheDir, out)
      const stamp = `${cached}.src`
      const mark = `${fs.statSync(source).size}:${fs.statSync(source).mtimeMs}`
      if (!fs.existsSync(cached) || !fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== mark) {
        fs.mkdirSync(path.dirname(cached), { recursive: true })
        const image = sharp(source).resize({ width: group.width, withoutEnlargement: true })
        await (group.format === 'jpeg' ? image.jpeg({ quality: 82, mozjpeg: true }) : image.png({ compressionLevel: 9, palette: false })).toFile(cached)
        fs.writeFileSync(stamp, mark)
        made += 1
      } else {
        kept += 1
      }
      const target = path.join(distDir, out)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(cached, target)
    }
  }
  return { made, kept }
}

const loadFonts = (root) => OG_FONT_FILES.map(({ file, ...font }) => {
  const bytes = fs.readFileSync(path.join(root, 'public/assets/og/fonts', file))
  return { ...font, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }
})

async function startRenderer(root) {
  const wasm = (spec) => fs.readFileSync(path.join(root, 'node_modules', spec))
  await prepare(wasm('satori/yoga.wasm'), wasm('@resvg/resvg-wasm/index_bg.wasm'))
  return loadFonts(root)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const longDate = (date) => `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`

// docs: [{ id, code, eyebrow, title, description, drives }]; changes: newest first, [{ date: Date, title }]
export async function writeOgAssets({ root, distDir, docs, changes }) {
  const art = await copyArt(root, distDir)
  const fonts = await startRenderer(root)
  const write = async (file, node) => {
    const target = path.join(distDir, 'assets/og', file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, await renderPng(node, fonts))
  }
  for (const topic of docs) {
    await write(`docs/${topic.id}.png`, docsCard({
      code: topic.code,
      section: topic.eyebrow,
      title: topic.title,
      description: topic.description,
      // as many entries as fit one line
      drives: topic.drives.split(/\s+-\s+/).filter(Boolean).reduce((kept, item) =>
        kept.join('').length + item.length + kept.length * 4 <= 60 ? [...kept, item] : kept, []),
    }))
  }
  await write('changelog.png', changelogCard({ entries: changes.slice(0, 3).map((c) => ({ date: longDate(c.date), title: c.title })) }))
  console.log(`[og] art: ${art.made} drawn, ${art.kept} from cache; ${docs.length} docs cards and the changelog card`)
}
