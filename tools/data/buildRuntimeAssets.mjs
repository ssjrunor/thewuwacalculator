/*
  Author: Runor Ewhro
  description: builds the generated data and images the app and workers load, before dev and builds.
*/

import { buildDisplayAssets } from './buildDisplayAssets.mjs'
import { buildSources } from './buildSources.mjs'
import { normalizeEchoIcons } from './normalizeEchoIcons.mjs'
import { stageOcrAssets } from './stageOcrAssets.mjs'

await buildSources()
await stageOcrAssets()
await normalizeEchoIcons()
await buildDisplayAssets()
