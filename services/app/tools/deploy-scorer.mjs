/*
  Author: Runor Ewhro
  description: deploys the scorer worker with the hash of its bundled rotation
               generator, which keys stored rotations by the running code
               (src/engine/leaderboard/rotationStore.ts). extra arguments go to
               wrangler deploy.
  usage: node tools/deploy-scorer.mjs [--staging] [wrangler args...]
         (--staging deploys wrangler.scorer.staging.jsonc, tools/staging.mjs)
*/

import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { generatorBundleHash } from './lib/fingerprint.mjs'

const service = resolve(import.meta.dirname, '..')
const generator = await generatorBundleHash()
process.stdout.write(`rotation generator ${generator.slice(0, 12)}\n`)
const extra = process.argv.slice(2)
const staging = extra[0] === '--staging'
const run = spawnSync('npx', ['wrangler', 'deploy', '-c', staging ? 'wrangler.scorer.staging.jsonc' : 'wrangler.scorer.jsonc',
  '--define', `LB_GENERATOR_SHA:"${generator}"`, ...extra.slice(staging ? 1 : 0)], { cwd: service, stdio: 'inherit' })
process.exit(run.status ?? 1)
