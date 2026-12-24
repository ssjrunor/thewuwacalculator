/*
  Author: Runor Ewhro
  description: checks the staging configs (tools/staging.mjs): every worker, database, bucket, kv namespace, queue and
               cross-worker binding is staging's own, and the api is served at the staging host with its load test
               routes open.
*/

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain node module, untyped
import { STAGING_HOST, stagingConfig } from '../tools/staging.mjs'
// @ts-expect-error plain node module, untyped
import { stripJsonc } from '../tools/lib/devScorerConfig.mjs'

const ids = { databaseId: '00000000-0000-4000-8000-000000000000', kvId: 'f'.repeat(32) }
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
// the parts of a wrangler config that name something outside it
interface WranglerConfig {
  name: string
  routes?: unknown[]
  vars?: Record<string, string>
  d1_databases?: { database_name: string; database_id: string }[]
  r2_buckets?: { bucket_name: string }[]
  kv_namespaces?: { binding: string; id: string }[]
  queues?: { producers?: { queue: string }[]; consumers?: { queue: string; dead_letter_queue?: string }[] }
  services?: { service: string }[]
  durable_objects?: { bindings: { name: string; script_name?: string }[] }
}

const staged = (file: string): WranglerConfig => JSON.parse(stripJsonc(stagingConfig(read(file), ids)))

// every name a config points at outside itself
function names(config: WranglerConfig): string[] {
  const queues: { queue: string; dead_letter_queue?: string }[] = [...config.queues?.producers ?? [], ...config.queues?.consumers ?? []]
  return [config.name, ...(config.d1_databases ?? []).flatMap((d) => [d.database_name, d.database_id]),
    ...(config.r2_buckets ?? []).map((b) => b.bucket_name), ...(config.kv_namespaces ?? []).map((k) => k.id),
    ...queues.flatMap((q) => [q.queue, q.dead_letter_queue].filter((name): name is string => !!name)),
    ...(config.services ?? []).map((s) => s.service),
    ...(config.durable_objects?.bindings ?? []).map((b) => b.script_name).filter((name): name is string => !!name)]
}

describe('staging configs', () => {
  it('uses no production resource names', () => {
    for (const file of ['wrangler.jsonc', 'wrangler.scorer.jsonc']) {
      // staging leaves out the shares
      const config: WranglerConfig = JSON.parse(stripJsonc(read(file)))
      config.kv_namespaces = config.kv_namespaces?.filter((kv) => kv.binding !== 'SHARES')
      const production = new Set(names(config))
      const staging = names(staged(file))
      expect(new Set(staging).size).toBe(production.size)
      expect(staging.filter((name) => production.has(name))).toEqual([])
    }
  })

  it('serves the api at the staging host with transfer and clone seeds open', () => {
    const api = staged('wrangler.jsonc')
    expect(api.routes).toEqual([{ pattern: STAGING_HOST, custom_domain: true }])
    expect(api.vars).toMatchObject({ APP_ORIGIN: `https://${STAGING_HOST}`, TRANSFER_OPEN: '1', SEED_OPEN: '1' })
    expect(staged('wrangler.scorer.jsonc').durable_objects?.bindings.find((b) => b.name === 'GOVERNOR')?.script_name)
      .toBe('twc-leaderboard-api-staging')
  })
})
