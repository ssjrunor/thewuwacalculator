/*
  Author: Runor Ewhro
  description: local dev only: scores builds in node for the local scorer worker, because long generations block
               workerd. one process runs a pool of worker threads (lib/pool.mjs).
*/

// usage: node tools/local-scorer.mjs [--port 8790] [--threads N]
// the worker posts a cell's builds (POST /score, from LOCAL_SCORER_URL, set by dev:full; leaderboard/scorer/score.ts)
//   and records the results; this server does not open the database
// rulesets are read from .wrangler/rulesets/<id>, written by the ruleset build

import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { poolSize } from './lib/pool.mjs'

const service = resolve(import.meta.dirname, '..')

if (isMainThread) {
  const { values } = parseArgs({ options: { port: { type: 'string', default: '8790' }, threads: { type: 'string' } } })
  if (values.threads !== undefined && !/^[1-9]\d*$/.test(values.threads)) {
    process.stderr.write(`--threads takes a whole number of threads, not ${values.threads}\n`)
    process.exit(1)
  }
  const size = values.threads ? Number(values.threads) : poolSize(availableParallelism(), totalmem())

  // each thread scores one request at a time; waiting requests are queued, interactive ones before bulk ones
  const idle = []
  const waiting = { interactive: [], bulk: [] }
  const pending = new Map()
  let nextId = 0
  const threads = Array.from({ length: size }, (_, index) => {
    const thread = new Worker(new URL(import.meta.url), { workerData: { index } })
    thread.on('message', ({ id, result, error }) => {
      const task = pending.get(id)
      pending.delete(id)
      if (error) task.reject(new Error(error))
      else task.resolve(result)
      release(thread)
    })
    thread.on('error', (error) => {
      process.stderr.write(`scorer thread ${index} failed: ${error.stack ?? error}\n`)
      process.exit(1)
    })
    idle.push(thread)
    return thread
  })
  const release = (thread) => {
    const next = waiting.interactive.shift() ?? waiting.bulk.shift()
    if (next) next(thread)
    else idle.push(thread)
  }
  // remove a waiting request whose caller disconnected (the dev server reloaded and dropped its queue); scores in
  // progress finish
  const take = (lane, gone) => idle.length ? Promise.resolve(idle.pop())
    : new Promise((resolveThread, reject) => {
      const line = waiting[lane === 'bulk' ? 'bulk' : 'interactive']
      line.push(resolveThread)
      gone.then(() => {
        const at = line.indexOf(resolveThread)
        if (at >= 0) { line.splice(at, 1); reject(new Error('caller went away')) }
      })
    })
  async function score(request, gone) {
    const thread = await take(request.lane, gone)
    const id = nextId++
    return new Promise((resolveScore, reject) => {
      pending.set(id, { resolve: resolveScore, reject })
      thread.postMessage({ id, request })
    })
  }

  const server = createServer((request, response) => {
    const reply = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)) }
    if (request.method === 'GET' && request.url === '/health') {
      return reply(200, { ok: true, threads: size, busy: size - idle.length,
        waiting: { interactive: waiting.interactive.length, bulk: waiting.bulk.length } })
    }
    // /score: a cell's builds, in order, on one thread
    if (request.method !== 'POST' || request.url !== '/score') return reply(404, { error: 'not found' })
    const chunks = []
    const gone = new Promise((resolveGone) => response.on('close', () => { if (!response.writableFinished) resolveGone() }))
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => {
      // respond to a non-json body with an error and continue serving
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (error) {
        reply(400, { error: `not json: ${error instanceof Error ? error.message : String(error)}` })
        return
      }
      score(body, gone)
        .then((result) => reply(200, result), (error) => {
          if (response.destroyed) return
          process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`)
          reply(500, { error: error instanceof Error ? error.message : String(error) })
        })
    })
  })
  const stop = () => { for (const thread of threads) void thread.terminate(); server.close() }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stop(); process.exit(130) })
  // report a port in use, usually by a scorer from an earlier dev session with that session's engine code
  server.on('error', (error) => {
    if (error.code !== 'EADDRINUSE') throw error
    process.stderr.write(`\nlocal scorer: port ${values.port} is taken, most likely by a scorer from an earlier dev:full still running`
      + ` with older engine code. stop it (lsof -nP -iTCP:${values.port} -sTCP:LISTEN shows its pid) and start dev:full again.\n\n`)
    stop()
    process.exit(1)
  })
  server.listen(Number(values.port), '127.0.0.1',
    () => process.stdout.write(`local scorer on http://127.0.0.1:${values.port}, ${size} threads\n`))
} else {
  const { loadEngine } = await import('./lib/engine.mjs')
  const { readFile } = await import('node:fs/promises')
  const engine = await loadEngine(['openRuleset', 'openScoringSession', 'scoreScenarioGroup', 'offlineAnchorExecutor', 'programShelf'])
  // key stored rotations by the generator bundled in this thread; the package's hash is of the code it was packaged
  // with
  const { generatorBundleHash } = await import('./lib/fingerprint.mjs')
  const generator = await generatorBundleHash()
  const { mkdir, rename, writeFile } = await import('node:fs/promises')
  // stored rotations (rotationStore.ts), one gzipped file per key (a plain `<key>.json` is read when there is no
  // gzipped copy), written to a temp file and renamed, so a reader sees only complete files
  const rotations = join(service, '.wrangler/rotations')
  await mkdir(rotations, { recursive: true })
  const { gzipSync, gunzipSync } = await import('node:zlib')
  const readOrNull = async (path) => {
    try { return await readFile(path) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  const rotationStore = {
    async get(key) {
      const packed = await readOrNull(join(rotations, `${key}.json.gz`))
      if (packed) return gunzipSync(packed).toString('utf8')
      return (await readOrNull(join(rotations, `${key}.json`)))?.toString('utf8') ?? null
    },
    async put(key, text) {
      const temp = join(rotations, `${key}.${process.pid}.${workerData.index}.tmp`)
      await writeFile(temp, gzipSync(text))
      await rename(temp, join(rotations, `${key}.json.gz`))
    },
  }

  // one session per ruleset in each thread, shared by every scenario it scores
  const sessions = new Map()
  const sessionFor = (rulesetId, manifestSha256) => {
    let session = sessions.get(rulesetId)
    if (!session) {
      session = (async () => {
        const folder = join(service, '.wrangler/rulesets', rulesetId)
        if (!existsSync(join(folder, 'manifest.json'))) throw new Error(`ruleset ${rulesetId} is not in .wrangler/rulesets`)
        // read files on request from the engine; openRuleset checks the manifest against the published hash and every file
        // against the manifest
        const files = { read: async (path) => {
          try {
            return new Uint8Array(await readFile(join(folder, path)))
          } catch (error) {
            if (error.code === 'ENOENT') return null
            throw error
          }
        } }
        const ruleset = await engine.openRuleset(files, { expectedManifestSha256: manifestSha256 })
        return engine.openScoringSession(ruleset)
      })()
      session.catch(() => sessions.delete(rulesetId))
      sessions.set(rulesetId, session)
    }
    return session
  }

  parentPort.on('message', async ({ id, request: { rulesetId, manifestSha256, scenarioId, lane, snapshots, programCheck, damageCheck, detail,
    programNamespaces } }) => {
    try {
      const session = await sessionFor(rulesetId, manifestSha256)
      const def = session.ruleset.defById.get(scenarioId)
      if (!def) throw new Error(`scenario ${scenarioId} is not in ruleset ${rulesetId}`)
      const started = Date.now()
      // the api's generator namespaces (program_namespaces); a new scorer's check sends none, which makes it generate with
      // this checkout's code
      const programs = engine.programShelf(rotationStore, session.ruleset, generator,
        programNamespaces ? new Map(Object.entries(programNamespaces)) : undefined)
      // score against the same packaged anchors as the worker
      const context = { ...session.context(engine.offlineAnchorExecutor((anchorsId) => session.ruleset.anchorsFor(anchorsId))), programs }
      const results = await engine.scoreScenarioGroup(snapshots, def, context,
        { programCheck: programCheck ?? 0, damageCheck: damageCheck ?? 0, detail: detail ?? 'full' })
      const ms = Date.now() - started
      if (results.length === 1) {
        const [result] = results
        process.stdout.write(`[${workerData.index}] ${lane ?? 'interactive'} ${scenarioId} ${result.status}${result.reason ? ` ${result.reason}` : ''} ${ms}ms`
          + `${programs.stats.hits ? ' (stored rotation)' : ''}\n`)
      } else {
        const counts = {}
        for (const result of results) counts[result.programSource ?? 'none'] = (counts[result.programSource ?? 'none'] ?? 0) + 1
        process.stdout.write(`[${workerData.index}] group ${scenarioId} ${results.length} builds ${ms}ms programs ${JSON.stringify(counts)}`
          + `${results.some((result) => result.programMismatch) ? ' PROGRAM MISMATCH' : ''}\n`)
      }
      // the worker stores the program text, so the parsed document is not returned
      parentPort.postMessage({ id, result: results.map((result) => ({ ...result, program: null })) })
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.stack ?? error.message : String(error) })
    }
  })
}
