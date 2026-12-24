/*
  Author: Runor Ewhro
  description: copies every board and registry shard to the backup bucket each night (leaderboard/shared/dump.ts). D1's copy is
               made by tools/backup.mjs.
*/

import type { ApiEnv } from '../../../env.ts'
import type { DumpReport } from '../../shared/dump.ts'
import { ALL_SHARDS, boardOf, shardStub } from '../../shared/stubs.ts'
import { everyBoard } from '../../db/rulesets.ts'

// the utc hour of the nightly copy, at the hourly cron
export const BACKUP_HOUR = 5
// objects copied at the same time
const WIDTH = 4
// the newest copy's manifest, and each copy's own below its folder
const LATEST_OBJECTS = 'objects/latest.json'

interface ObjectsManifest {
  at: number
  // the folder of the copy
  prefix: string
  // each object's copy, by `boards/<resonator>` or `cards/<shard>`
  objects: Record<string, DumpReport>
  failed: string[]
}

type BackupEnv = Pick<ApiEnv, 'DB' | 'BOARDS' | 'CARD_REGISTRY' | 'BACKUPS'>

// copies every object; one that fails is listed in the manifest, which is stored in either case
export async function backUpObjects(env: BackupEnv, now: number): Promise<ObjectsManifest> {
  if (!env.BACKUPS) throw new Error('the BACKUPS bucket is not bound')
  const prefix = `objects/${new Date(now).toISOString().replace(/[:.]/g, '-')}`
  const manifest: ObjectsManifest = { at: now, prefix, objects: {}, failed: [] }
  const waiting = [
    ...(await everyBoard(env.DB)).map((id) => ({ name: `boards/${id}`, copy: () => boardOf(env, id).backUp(Number(id), `${prefix}/boards/${id}`) })),
    ...ALL_SHARDS.map((shard) => ({ name: `cards/${shard}`, copy: () => shardStub(env, shard).backUp(shard, `${prefix}/cards/${shard}`) })),
  ]
  await Promise.all(Array.from({ length: WIDTH }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      try {
        manifest.objects[next.name] = await next.copy()
      } catch (error) {
        console.error('object not copied', next.name, error)
        manifest.failed.push(next.name)
      }
    }
  }))
  const text = JSON.stringify(manifest)
  await env.BACKUPS.put(`${prefix}/manifest.json`, text, { httpMetadata: { contentType: 'application/json' } })
  await env.BACKUPS.put(LATEST_OBJECTS, text, { httpMetadata: { contentType: 'application/json' } })
  return manifest
}

// the newest copy's manifest, or null
export const latestObjects = async (bucket: R2Bucket): Promise<ObjectsManifest | null> =>
  await (await bucket.get(LATEST_OBJECTS))?.json<ObjectsManifest>() ?? null
