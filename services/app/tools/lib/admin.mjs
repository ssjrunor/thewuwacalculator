/*
  Author: Runor Ewhro
  description: the client of the api's /admin routes for local tools (tools/admin.mjs,
               scripts/leaderboard/tools/lb.mjs and transfer.mjs), including card reads through the staff intake.
*/

// local: the running dev:full api, with DEV_ADMIN_TOKEN from .dev.vars (localhost only)
// remote: LB_API_ORIGIN through cloudflare access, with a service token (CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET
//   from the gitignored .env or the shell)

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

export const LOCAL_ORIGIN = 'http://127.0.0.1:8787'
export const DEV_VARS = join(resolve(import.meta.dirname, '../..'), '.dev.vars')

// KEY=value lines; quotes stripped, comments and blanks skipped
export function parseDevVars(text) {
  const vars = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!match || line.trim().startsWith('#')) continue
    vars[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return vars
}

// the dev token in .dev.vars; null when absent or too short to accept
export function devToken(path = DEV_VARS) {
  if (!existsSync(path)) return null
  const token = parseDevVars(readFileSync(path, 'utf8')).DEV_ADMIN_TOKEN
  return token && token.length >= 32 ? token : null
}

// a line to add to .dev.vars: 32 random bytes as hex
export const newDevTokenLine = () => `DEV_ADMIN_TOKEN=${randomBytes(32).toString('hex')}`

// headers that authenticate an admin request: the dev token locally, an access service token remotely
export function adminHeaders({ remote, token, accessId, accessSecret }) {
  if (remote) {
    if (!accessId || !accessSecret) throw new Error('set CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET (an access service token) for --remote')
    return { 'cf-access-client-id': accessId, 'cf-access-client-secret': accessSecret }
  }
  if (!token) throw new Error('no DEV_ADMIN_TOKEN in services/app/.dev.vars: run `node tools/lb.mjs init`, then restart dev:full')
  return { 'x-lb-dev-admin': token }
}

// the api's origin: --api, LB_API_ORIGIN with --remote, else the local dev:full api
export function apiOrigin({ api, remote }) {
  const origin = (api ?? (remote ? process.env.LB_API_ORIGIN : LOCAL_ORIGIN) ?? '').replace(/\/$/, '')
  if ((remote || api) && !origin) throw new Error('set LB_API_ORIGIN (or pass --api) for --remote')
  return origin
}

// errors of a reused keep-alive socket closed by the server, before the request was received
const staleSocket = (error) => ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(error?.cause?.code)

// a client for one api: `admin(method, path, body, options)` calls /api/lb/admin<path> and throws an error response's
// code and message; `options` is `true` (or `{ raw: true }`) for a byte body, with extra `headers`; `retrying(call)`
// repeats a call for a few minutes while the api is unreachable or returns a 5xx (a dev api restarting), for calls
// that are safe to repeat
export function adminClient({ origin, remote, log = (line) => process.stdout.write(line) }) {
  let headers
  const signIn = () => headers ??= adminHeaders({ remote, token: devToken(),
    accessId: process.env.CF_ACCESS_CLIENT_ID, accessSecret: process.env.CF_ACCESS_CLIENT_SECRET })
  const unanswered = (error) => {
    const why = error?.cause?.code ?? error?.message ?? ''
    return new Error(remote ? `${origin} did not answer: ${why}` : `the local api at ${origin} did not answer (${why}): is dev:full running?`)
  }

  async function admin(method, path, body, options = false) {
    const { raw = false, headers: extra = {} } = typeof options === 'boolean' ? { raw: options } : options
    const send = () => fetch(`${origin}/api/lb/admin${path}`, {
      method,
      headers: { ...signIn(), ...(body === undefined ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...extra },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    })
    // retry once on a fresh connection, for every method: the api drops a connection idle for ~5 s, such as after a
    // blocking step (ship's database backup), and fetch resends only GET and PUT. a POST that was received is refused
    // the second time (publish and rollout return "already")
    const response = await send()
      .catch((error) => { if (staleSocket(error)) return send(); throw error })
      .catch((error) => { throw unanswered(error) })
    // a dev api restarting mid-request cuts the body or returns a plain-text 5xx; both are reported as retryable errors
    // for retrying()
    const text = await response.text().catch((error) => { throw unanswered(error) })
    let value = null
    try { value = text ? JSON.parse(text) : null } catch { if (response.ok) throw new Error(`${method} ${path}: ${response.status} not json: ${text.slice(0, 200)}`) }
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${value?.error?.code ?? ''} ${value?.error?.message ?? text.slice(0, 200)}`)
    return value
  }

  async function retrying(call) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await call()
      } catch (error) {
        const lost = /did not answer|: 5\d\d /.test(error.message)
        if (!lost || attempt >= 12) throw error
        log(`\n${error.message.split('\n')[0]}; trying again\n`)
        await wait(Math.min(30_000, 2_000 * (attempt + 1)))
      }
    }
  }

  return { admin, retrying, origin, remote }
}

const cardPath = (id) => `/cards/${encodeURIComponent(id)}`
const lastEvent = (card) => Math.max(0, ...card.events.map((event) => event.at))

// reads cards with the current reader: each input is a card id, a build id, or a card link or file name (sent through
// the staff intake, which queues a new card's read). prints each queued card and, with `wait`, its read's result (the
// build, or the refusal), for up to five minutes per card
export async function readSubmissions({ admin, retrying }, inputs, { wait: waitForReads = true, out }) {
  const queued = []
  for (const input of inputs) {
    // a card id is its registry shard (one hex digit) and number ("a-1k2"); a build id starts with its resonator
    let submissionId = /^[0-9a-f]-[0-9a-z]+$/.test(input) ? input
      : /^\d{4}-[0-9a-z]+$/.test(input) ? (await admin('GET', `/builds/${encodeURIComponent(input)}/card`)).cardId
      : null
    let since
    if (submissionId) {
      since = lastEvent(await admin('GET', cardPath(submissionId)))
      await admin('POST', `${cardPath(submissionId)}/reread`, {})
    } else {
      // a link goes through the staff intake, which queues a new card, or one refused by an older reader, and returns a
      // known card's id. the intake first marks it fetched or pending, so a later placement or refusal is from this
      // read
      const submitted = await admin('POST', '/cards', { input })
      submissionId = submitted.cardId
      since = lastEvent(await admin('GET', cardPath(submissionId)))
      if (submitted.duplicate) await admin('POST', `${cardPath(submissionId)}/reread`, {})
    }
    out(`${submissionId}  queued${submissionId === input ? '' : `  (${input.length > 60 ? `${input.slice(0, 57)}...` : input})`}`)
    queued.push({ cardId: submissionId, since })
  }
  if (!waitForReads) return
  // a read ends with the card placed or refused; the reader takes a few seconds a card, longer on a newly started
  // browser
  const deadline = Date.now() + 5 * 60_000
  for (const { cardId: submissionId, since } of queued) {
    let card
    for (;;) {
      card = await retrying(() => admin('GET', cardPath(submissionId)))
      if (card.events.some((event) => event.at > since && (event.kind === 'card.placed' || event.kind === 'card.reject'))) break
      if (Date.now() > deadline) {
        out(`${submissionId}  still reading after 5 min; check it with GET /api/lb/admin/cards/${submissionId}`)
        card = null
        break
      }
      await wait(2_000)
    }
    if (!card) continue
    const read = card.read
    const flags = read?.confidence?.flags ?? []
    const issues = read?.confidence?.issues ?? []
    const name = read?.snapshot ? (read.snapshot.name ?? '(no name)') : null
    out(`${submissionId}  ${card.status === 'read' ? `read as ${card.buildId}` : `refused: ${card.rejectReason}`}  reader ${read?.parserVer ?? '?'}` +
      `${read?.uid ? `  uid ${read.uid}` : ''}${name ? `  name ${name}` : ''}` +
      `${issues.length ? `  issues ${issues.join(',')}` : ''}${flags.length ? `  flags ${flags.join(',')}` : ''}`)
  }
}
