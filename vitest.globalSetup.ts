/*
  Author: Runor Ewhro
  description: builds the generated files once before a test run, so tests read them in step with their sources.
*/

// @ts-expect-error a plain js build tool without types
import { buildSources } from './tools/data/buildSources.mjs'

export default () => buildSources()
