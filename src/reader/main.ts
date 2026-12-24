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
    return makeBuildRead(parsed, gameVer, Math.round(performance.now() - started))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return failedBuildRead(message, Math.round(performance.now() - started))
  }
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
