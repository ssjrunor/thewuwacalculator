/*
  Author: Runor Ewhro
  description: tells a tab that the server now runs a newer build. a deploy
               removes the old hashed chunks and workers, and the asset host
               answers those paths with the app html, so a worker or lazy
               chunk from the old build fails to load without a message.
*/

export const STALE_BUILD_MESSAGE = 'oh- the app was updated. please reload.'

// a negative answer is reused briefly so a burst of failures fetches once.
const RECHECK_MS = 10_000

let stale = false
let inFlight: Promise<boolean> | null = null
let checkedAt = 0
const listeners = new Set<() => void>()

const ENTRY_TAG = /<script\b[^>]*>/gi
const MODULE_TYPE = /\btype\s*=\s*["']module["']/i
const SRC_ATTR = /\bsrc\s*=\s*["']([^"']+)["']/i

// only hashed build output counts. dev serves source paths, which never go stale.
function isBuiltEntry(src: string): boolean {
  return src.includes('/assets/')
}

function entriesInHtml(html: string): string[] {
  const entries: string[] = []
  for (const tag of html.match(ENTRY_TAG) ?? []) {
    if (!MODULE_TYPE.test(tag)) continue
    const src = SRC_ATTR.exec(tag)?.[1]
    if (src && isBuiltEntry(src)) entries.push(src)
  }
  return entries.sort()
}

interface BuildDocument {
  querySelectorAll(selector: string): Iterable<{ getAttribute(name: string): string | null }>
}

function entriesInDocument(page: BuildDocument): string[] {
  return [...page.querySelectorAll('script[type="module"][src]')]
    .map((script) => script.getAttribute('src') ?? '')
    .filter(isBuiltEntry)
    .sort()
}

async function compareWithServer(page: BuildDocument): Promise<boolean> {
  const loaded = entriesInDocument(page)
  if (loaded.length === 0) return false
  try {
    const baseUrl = (import.meta as ImportMeta & { env: { BASE_URL: string } }).env.BASE_URL
    const response = await fetch(baseUrl, { cache: 'no-store' })
    if (!response.ok) return false
    const served = entriesInHtml(await response.text())
    return served.length > 0 && served.join('\n') !== loaded.join('\n')
  } catch {
    // offline or blocked: say nothing rather than claim an update.
    return false
  }
}

function markStale(): void {
  if (stale) return
  stale = true
  for (const listener of listeners) listener()
}

/** asks the server which build it serves. true once this tab is behind. */
export function checkStaleBuild(): Promise<boolean> {
  if (stale) return Promise.resolve(true)
  const page = (globalThis as { document?: BuildDocument }).document
  if (!page) return Promise.resolve(false)
  if (inFlight) return inFlight
  if (Date.now() - checkedAt < RECHECK_MS) return Promise.resolve(false)
  inFlight = compareWithServer(page).then((behind) => {
    inFlight = null
    checkedAt = Date.now()
    if (behind) markStale()
    return behind
  })
  return inFlight
}

/** the error a failed worker should report: the update notice when the tab is behind. */
export async function staleBuildError(fallback: string): Promise<Error> {
  return new Error(await checkStaleBuild() ? STALE_BUILD_MESSAGE : fallback)
}

/** runs once when the tab is found behind, at once if it already is. */
export function onStaleBuild(listener: () => void): () => void {
  if (stale) {
    listener()
    return () => {}
  }
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
