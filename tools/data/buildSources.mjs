/*
  Author: Runor Ewhro
  description: builds the generated files that type checks, tests and the app import or read, none of them in git. runs
               after npm install, before dev and builds, and before every test run. the display images take minutes the
               first time, so buildRuntimeAssets.mjs makes those only for dev and builds.
*/

import { fileURLToPath } from 'node:url'
import { buildChangelogNotice } from '../content/buildChangelogNotice.ts'
import { buildSeoExtras } from '../seo/buildSeoExtras.mjs'
import { buildGameData } from './buildGameData.mjs'

export async function buildSources() {
  await buildChangelogNotice()
  await buildSeoExtras()
  await buildGameData()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildSources()
