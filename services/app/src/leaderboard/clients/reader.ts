/*
  Author: Runor Ewhro
  description: reads cards on the reader page through browser rendering, one browser page per batch.
*/

// a reader leases an idle page left by an earlier batch, else launches a browser
// a bulk batch (keepsReaderWarm) leaves the browser running for KEEP_ALIVE_MS, until RECYCLE_AFTER reads; a lone card
//   closes the browser it launched, because an idle browser is billed
// a failed read closes the browser, and `wallMs` is the whole read including browser start, for /admin/health

import type { Browser, BrowserWorker, Page } from '@cloudflare/puppeteer'

// half the api's bundle, loaded by the first read that needs a browser
let driver: Promise<typeof import('@cloudflare/puppeteer').default> | null = null
const puppeteerDriver = () => driver ??= import('@cloudflare/puppeteer').then((module) => module.default)
import type { BuildReadResult } from '@lb/contract/read'
import { BUILD_PARSER_VER } from '@lb/parser-version'
import type { ReadMessage } from '../shared/messages.ts'
import { toBase64 } from '../../platform/shared/codec.ts'

declare module '../../platform/http/router.ts' {
  interface ApiServices {
    // reads a card image; browser rendering on READER_URL by default
    reader?: BuildReader
  }
}

export type BuildReader = ((bytes: Uint8Array<ArrayBuffer>, contentType: string) => Promise<BuildReadResult>) & {
  // release this reader's browser; a test reader may have none
  release?: () => Promise<void>
}

// thrown when no reader page could be opened (browser rendering or the app is down); the card itself was not tried
export class ReaderUnavailable extends Error {
  constructor(cause: unknown) {
    super(`reader page not available: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'ReaderUnavailable'
  }
}

const READY_TIMEOUT_MS = 30_000
// how long an idle reader browser waits for the next batch, billed as browser hours
const KEEP_ALIVE_MS = 60_000
// reads a page runs before its browser is closed and relaunched, which bounds a slow leak
const RECYCLE_AFTER = 300
// a batch's page lease: a queue consumer's longest run, after which a crashed batch's page is free
const LEASE_MS = 15 * 60_000
// idle sessions tried before launching; each try is a connection round trip
const REUSE_TRIES = 3

interface PageInfo { parserVer: string; mode: string; cores: number }

// a browser this reader uses; `reused` when an earlier batch left it running
interface Held { browser: Browser; page: Page; reused: boolean }

// whether a batch leaves the browser running: several cards, or one of a bulk send split across batches
export const keepsReaderWarm = (messages: Array<Pick<ReadMessage, 'bulk'>>): boolean =>
  messages.length > 1 || messages.some((message) => message.bulk === true)

// a page's lease (window.twcReader.lease), for one batch at a time
const leasePage = (page: Page): Promise<boolean> =>
  page.evaluate(`window.twcReader ? window.twcReader.lease(${LEASE_MS}) : false`).catch(() => false) as Promise<boolean>

// an idle reader page from an earlier batch, leased to this reader, or null. sessions without a connection are tried
// first; only the lease shows a page is idle, because a connection id can outlast its connection (in miniflare they
// are not cleared)
async function reuse(binding: BrowserWorker, target: string): Promise<Held | null> {
  let sessions
  try {
    sessions = await (await puppeteerDriver()).sessions(binding)
  } catch {
    return null
  }
  sessions.sort((left, right) => Number(!!left.connectionId) - Number(!!right.connectionId))
  for (const session of sessions.slice(0, REUSE_TRIES)) {
    let browser: Browser
    try {
      browser = await (await puppeteerDriver()).connect(binding, session.sessionId)
    } catch {
      continue
    }
    const page = (await browser.pages().catch(() => [])).find((open) => open.url() === target)
    if (page && await leasePage(page)) {
      const info = await pageInfo(page)
      if (info?.parserVer === BUILD_PARSER_VER) return { browser, page, reused: true }
      // a page from an earlier reader version: close its browser and load the current page in a new one
      await browser.close().catch(() => undefined)
      continue
    }
    await browser.disconnect().catch(() => undefined)
  }
  return null
}

async function launch(binding: BrowserWorker, target: string, keepWarm: boolean): Promise<Held> {
  // a lone card's browser is closed on release, so it requests no keep-alive
  const browser = await (await puppeteerDriver()).launch(binding, keepWarm ? { keep_alive: KEEP_ALIVE_MS } : undefined)
  try {
    const page = await browser.newPage()
    await page.goto(target, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction('typeof window.twcReader === "object"', { timeout: READY_TIMEOUT_MS })
    const info = await pageInfo(page)
    await leasePage(page)
    console.log('reader page', JSON.stringify({ parserVer: info?.parserVer, expected: BUILD_PARSER_VER, cores: info?.cores }))
    return { browser, page, reused: false }
  } catch (error) {
    await browser.close().catch(() => undefined)
    throw error
  }
}

async function pageInfo(page: Page): Promise<PageInfo | null> {
  return page.evaluate('window.twcReader ? window.twcReader.ready : null').catch(() => null) as Promise<PageInfo | null>
}

export function browserReader(browserBinding: BrowserWorker, readerUrl: string, mode: string,
  { keepWarm = false }: { keepWarm?: boolean } = {}): BuildReader {
  const url = new URL(readerUrl)
  url.searchParams.set('mode', mode)
  const target = url.toString()
  let open: Promise<Held> | null = null

  const reader: BuildReader = async (bytes, contentType) => {
    const started = Date.now()
    open ??= (async () => {
      const reused = await reuse(browserBinding, target)
      console.log('reader browser', JSON.stringify({ reused: !!reused }))
      return reused ?? launch(browserBinding, target, keepWarm)
    })()
    let held: Held
    try {
      held = await open
    } catch (error) {
      open = null
      throw new ReaderUnavailable(error)
    }
    try {
      const read = await held.page.evaluate(
        (image: string, type: string) => (globalThis as unknown as { twcReader: { read(a: string, b: string): Promise<unknown> } })
          .twcReader.read(image, type),
        toBase64(bytes), contentType,
      ) as BuildReadResult
      return { ...read, wallMs: Date.now() - started }
    } catch (error) {
      // close the browser after a transport or page failure because its state is unknown; the batch's next card starts a
      // new one
      open = null
      await held.browser.close().catch(() => undefined)
      throw error
    }
  }

  reader.release = async () => {
    const held = await open?.catch(() => null)
    open = null
    if (!held) return
    const reads = await held.page.evaluate('window.twcReader.free(), window.twcReader.reads').catch(() => RECYCLE_AFTER) as number
    if (reads >= RECYCLE_AFTER || !(keepWarm || held.reused)) await held.browser.close().catch(() => undefined)
    // a disconnect ends this worker's connection only; the browser and its loaded page stay open for the next batch
    else await held.browser.disconnect().catch(() => undefined)
  }
  return reader
}
