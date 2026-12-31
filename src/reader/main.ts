/*
  Author: Runor Ewhro
  description: loads the game catalogs and processes card images for the browser reader.
*/

import type { BuildReadResult } from '@/domain/leaderboard/read'
import { DEF_GAME_DATA_MODE, type GameDataMode } from '@/domain/entities/gameDataMode'
import { initCoreGameData } from '@/data/gameData/index'
import { keepReaderWarm, prsBldFromMg } from '@/engine/echoParser/ocrParsing'
import { BUILD_PARSER_VER } from '@/engine/echoParser/version'
import { failedBuildRead, makeBuildRead } from '@/engine/echoParser/buildRead'
import { GAME_DATA_VER } from '@/shared/lib/appMetadata'
import { CARD_HEIGHT, CARD_WIDTH, PLAYER_NAME } from '@/engine/echoParser/cardRegions'

export interface BuildReaderInfo {
  parserVer: string
  gameVer: string
  mode: GameDataMode
  // the page's core count, which sets the number of parallel reads
  cores: number
}

export interface BuildReader {
  ready: Promise<BuildReaderInfo>
  read(imageBase64: string, contentType: string): Promise<BuildReadResult>
  // read count for page recycling
  reads: number
  // reserve the page for one dispatcher for ms milliseconds and reject overlapping leases
  lease(ms: number): boolean
  // returns the page for the next batch
  free(): void
}

declare global {
  interface Window {
    twcReader: BuildReader
  }
}

function readMode(): GameDataMode {
  const mode = new URLSearchParams(window.location.search).get('mode')
  return mode === 'live' || mode === 'beta' ? mode : DEF_GAME_DATA_MODE
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

keepReaderWarm(true)
const mode = readMode()
const gameVer = `${GAME_DATA_VER}/${mode}`
// load picker catalogs once for the page's data mode
const ready: Promise<BuildReaderInfo> = initCoreGameData({ mode, resonatorIds: [] })
  .then(() => ({ parserVer: BUILD_PARSER_VER, gameVer, mode, cores: navigator.hardwareConcurrency || 1 }))

async function readOnce(imageBase64: string, contentType: string): Promise<BuildReadResult> {
  await ready
  const started = performance.now()
  const file = new File([decodeBase64(imageBase64)], 'card', { type: contentType })
  try {
    const parsed = await prsBldFromMg(file)
    const read = makeBuildRead(parsed, gameVer, Math.round(performance.now() - started))
    return (read.confidence.flags ?? []).some((flag) => NAME_EVIDENCE.has(flag)) ? { ...read, evidence: { name: await nameStrip(file) } } : read
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return failedBuildRead(message, Math.round(performance.now() - started))
  }
}

// name flags whose name line goes with the read for a second read; a card that prints no name has nothing to read
const NAME_EVIDENCE = new Set(['name_unconfirmed', 'name_edge', 'name_unread', 'name_obscured'])
// the name line on the 1920 x 1080 card, label included, wide enough for the longest name, drawn at twice its size
const STRIP = { x: 0, y: PLAYER_NAME.y - 4, width: 640, height: PLAYER_NAME.height + 5, scale: 2 }

// the card's name line as a base64 png, from the card scaled to 1920 x 1080 as the parser reads it
async function nameStrip(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const canvas = new OffscreenCanvas(STRIP.width * STRIP.scale, STRIP.height * STRIP.scale)
  const sx = bitmap.width / CARD_WIDTH
  const sy = bitmap.height / CARD_HEIGHT
  canvas.getContext('2d')!.drawImage(bitmap, STRIP.x * sx, STRIP.y * sy, STRIP.width * sx, STRIP.height * sy, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  let binary = ''
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index])
  return btoa(binary)
}

// queue reads because a warm parse shares one ocr worker per model
let queue: Promise<unknown> = Promise.resolve()

let leasedUntil = 0

window.twcReader = {
  ready,
  reads: 0,
  lease(ms) {
    const now = Date.now()
    if (leasedUntil > now) return false
    leasedUntil = now + ms
    return true
  },
  free() {
    leasedUntil = 0
  },
  read(imageBase64, contentType) {
    window.twcReader.reads += 1
    const next = queue.then(() => readOnce(imageBase64, contentType))
    // return the original promise to the caller and continue processing queued reads after a failure
    queue = next.catch(() => undefined)
    return next
  },
}
