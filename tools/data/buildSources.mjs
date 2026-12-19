/*
  Author: Runor Ewhro
  description: builds the changelog notice and game data without processing display images.
*/

import { fileURLToPath } from 'node:url'
import { buildChangelogNotice } from '../content/buildChangelogNotice.ts'
import { buildGameData } from './buildGameData.mjs'

export async function buildSources() {
  await buildChangelogNotice()
  await buildGameData()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildSources()
