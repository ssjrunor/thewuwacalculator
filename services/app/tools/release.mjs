/*
  Author: Runor Ewhro
  description: releases the api and the scorer: checks, a database backup when a migration is pending, migrations, both
               workers, then checks of the deployed service. a failed step stops the release and prints the rollback
               commands; it never rolls back by itself, because a rollback cannot undo a migration. it stops before any
               deploy when the scorer's engine versions differ from the live ruleset's, which the scorer would refuse.
  usage: node services/app/tools/release.mjs [--env staging] [--only api|scorer] [--skip-checks] [--dry-run] [--new-engine]
         (production checks read LB_API_ORIGIN, https://beta.thewuwacalculator.com when unset; --env staging releases the
         staging copy from wrangler.staging.jsonc and wrangler.scorer.staging.jsonc (tools/staging.mjs), without a
         backup, and checks STAGING_HOST)
*/

import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { STAGING_HOST, SUFFIX } from './staging.mjs'
import { stripJsonc } from './lib/devScorerConfig.mjs'

const { values } = parseArgs({ options: { only: { type: 'string' }, 'skip-checks': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  env: { type: 'string' }, 'new-engine': { type: 'boolean' } } })
if (values.only && !['api', 'scorer'].includes(values.only)) throw new Error('--only takes api or scorer')
if (values.env && values.env !== 'staging') throw new Error('--env takes staging')
const staging = values.env === 'staging'

const service = resolve(import.meta.dirname, '..')
const root = resolve(service, '../..')
const ORIGIN = (staging ? `https://${STAGING_HOST}` : process.env.LB_API_ORIGIN || 'https://beta.thewuwacalculator.com').replace(/\/$/, '')
const API = `twc-leaderboard-api${staging ? SUFFIX : ''}`
const SCORER = `twc-leaderboard-scorer${staging ? SUFFIX : ''}`
const API_CONFIG = staging ? 'wrangler.staging.jsonc' : 'wrangler.jsonc'
const SCORER_CONFIG = staging ? 'wrangler.scorer.staging.jsonc' : 'wrangler.scorer.jsonc'
if (staging && !existsSync(join(service, API_CONFIG))) throw new Error('no staging config: run tools/staging.mjs create (or config)')
// a new version takes a few seconds to reach every location
const CHECK_TRIES = 10
const CHECK_EVERY_MS = 6_000

const log = (line) => process.stdout.write(`${line}\n`)
const deployed = []

function fail(step, why) {
  log(`\nrelease stopped at: ${step}${why ? ` (${why})` : ''}`)
  if (deployed.length) {
    log('roll back with (from services/app):')
    for (const { name, before } of deployed) log(`  npx wrangler rollback ${before ?? ''} --name ${name}`.replace('  --', ' --'))
    log('a rollback keeps applied migrations, and cannot cross a change of Durable Object classes')
  } else log('nothing was deployed')
  process.exit(1)
}

function run(step, command, list, { cwd = service, capture = false } = {}) {
  log(`\n${step}`)
  const result = spawnSync(command, list, { cwd, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' })
  if (result.status !== 0) fail(step, `exit ${result.status ?? result.signal}`)
  return result.stdout ?? ''
}

// the version that has all of a worker's traffic, or null
function liveVersion(name) {
  const result = spawnSync('npx', ['wrangler', 'deployments', 'status', '--name', name, '--json'], { cwd: service, encoding: 'utf8' })
  try {
    return JSON.parse(result.stdout).versions?.find((version) => version.percentage === 100)?.version_id ?? null
  } catch {
    return null
  }
}

function deploy(name, command, list) {
  const before = liveVersion(name)
  log(`${name} now at ${before ?? 'an unknown version'}`)
  // listed first, because a deploy can fail after its upload
  deployed.push({ name, before })
  run(`deploy ${name}`, command, list)
  const after = liveVersion(name)
  if (after && after === before) fail(`deploy ${name}`, 'the live version did not change')
}

// one address on the origin: the app's routes at /api, the leaderboard's at /api/lb
async function answers(path, check) {
  let why = ''
  for (let attempt = 0; attempt < CHECK_TRIES; attempt += 1) {
    try {
      const response = await fetch(`${ORIGIN}${path}`, { signal: AbortSignal.timeout(15_000) })
      const body = await response.json().catch(() => null)
      why = response.ok ? check?.(body) ?? '' : `${response.status} ${JSON.stringify(body)?.slice(0, 200) ?? ''}`
      if (!why) { log(`  ok  ${path}`); return body }
    } catch (error) {
      why = error instanceof Error ? error.message : String(error)
    }
    await wait(CHECK_EVERY_MS)
  }
  return fail(`check ${path}`, why)
}

const api = values.only !== 'scorer'
const scorer = values.only !== 'api'

if (!values['skip-checks']) {
  run('typecheck', 'npx', ['tsc', '--noEmit', '-p', 'tsconfig.json'])
  run('tests', 'npx', ['vitest', 'run', 'services/app/tests', 'src/engine/leaderboard', 'src/domain/leaderboard'], { cwd: root })
  if (api) run('api bundle', 'npx', ['wrangler', 'deploy', '--dry-run', '-c', API_CONFIG, '--outdir', join(tmpdir(), 'lb-api')])
  if (scorer) run('scorer bundle', 'npx', ['wrangler', 'deploy', '--dry-run', '-c', SCORER_CONFIG, '--outdir', join(tmpdir(), 'lb-scorer')])
}

// the scorer refuses a ruleset stamped with other versions than its own (src/engine/leaderboard/ruleset.ts), so a
// release whose engine versions differ from the live ruleset's stops every score until a new ruleset goes live.
// --new-engine releases it anyway, for a rollout that follows at once
if (scorer && !values['new-engine']) {
  const source = readFileSync(join(root, 'src/engine/leaderboard/version.ts'), 'utf8')
  const ours = Object.fromEntries([...source.matchAll(/export const (\w+_VER) = '([^']+)'/g)].map((match) => [match[1], match[2]]))
  const answer = run('live ruleset versions', 'npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '-c', API_CONFIG, '--json',
    '--command', "SELECT engine_ver, rotation_ver FROM rulesets WHERE status = 'live'"], { capture: true })
  const live = JSON.parse(answer)[0]?.results?.[0]
  if (live && (live.engine_ver !== ours.LEADERBOARD_ENGINE_VER || live.rotation_ver !== ours.ROTATION_GEN_VER)) {
    fail('live ruleset versions', `live ruleset ${live.engine_ver} / ${live.rotation_ver}, this code `
      + `${ours.LEADERBOARD_ENGINE_VER} / ${ours.ROTATION_GEN_VER}: the scorer would refuse it (--new-engine to release anyway)`)
  }
  log(live ? `  ok  ${live.engine_ver} / ${live.rotation_ver}` : '  --  no live ruleset')
}

if (api) {
  const pending = run('pending migrations', 'npx', ['wrangler', 'd1', 'migrations', 'list', 'DB', '--remote', '-c', API_CONFIG], { capture: true })
  const files = [...new Set(pending.match(/\d{4}_\w+\.sql/g) ?? [])]
  log(files.length ? files.join('\n') : 'none')
  if (files.length && !values['dry-run']) {
    if (!staging) run('database backup', process.execPath, ['tools/backup.mjs'])
    run('migrations', 'npx', ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--remote', '-c', API_CONFIG])
  }
}

if (values['dry-run']) {
  log('\ndry run: nothing was deployed')
  process.exit(0)
}

// a first staging release: the api binds the scorer as a service and the scorer binds the api's objects, so the api
// goes first without its scorer binding, then the scorer, then the api whole
if (staging && api && scorer && !liveVersion(SCORER)) {
  const bootstrap = join(service, 'wrangler.staging.bootstrap.jsonc')
  const config = JSON.parse(stripJsonc(readFileSync(join(service, API_CONFIG), 'utf8')))
  delete config.services
  writeFileSync(bootstrap, JSON.stringify(config, null, 2))
  try {
    run(`deploy ${API} without its scorer binding`, 'npx', ['wrangler', 'deploy', '-c', bootstrap])
  } finally {
    rmSync(bootstrap, { force: true })
  }
  deploy(SCORER, process.execPath, ['tools/deploy-scorer.mjs', '--staging'])
  deploy(API, 'npx', ['wrangler', 'deploy', '-c', API_CONFIG])
} else {
  if (api) deploy(API, 'npx', ['wrangler', 'deploy', '-c', API_CONFIG])
  if (scorer) deploy(SCORER, process.execPath, ['tools/deploy-scorer.mjs', ...staging ? ['--staging'] : []])
}

log(`\nchecks of ${ORIGIN}`)
await answers('/api/healthz', (body) => body?.ok ? '' : 'not ok')
const status = await answers('/api/status', (body) => body?.mode ? '' : 'no mode')
if (status.mode === 'closed') log('  --  the service is closed: boards are not checked')
else {
  await answers('/api/readyz', (body) => body?.ok ? '' : `down: ${JSON.stringify(body?.checks)}`)
  // a fresh staging copy has no boards until its data is loaded
  const boards = await answers('/api/lb/boards', (body) => body?.boards?.length || (staging && Array.isArray(body?.boards)) ? '' : 'no boards')
  if (!boards.boards.length) log('  --  no boards yet: load a copy (transfer.mjs) and seed clones')
  else {
    const resonator = boards.boards.find((board) => board.entries || board.total)?.resonatorId ?? boards.boards[0].resonatorId
    const board = await answers(`/api/lb/boards/${resonator}`, (body) => Array.isArray(body?.rows) ? '' : 'no rows')
    if (board.rows[0]) await answers(`/api/lb/builds/${board.rows[0].buildId}`, (body) => body?.buildId || body?.build ? '' : 'no build')
  }
}
log('\nreleased')
