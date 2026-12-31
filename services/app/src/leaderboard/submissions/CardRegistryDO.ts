/*
  Author: Runor Ewhro
  description: a submission registry shard as a Durable Object (idFromName of its hex digit): each method is one call into
               registry.ts with the shard number.
*/

import { DurableObject } from 'cloudflare:workers'
import { durableSql } from '../../platform/shared/sql.ts'
import { loadPart, type LoadPart } from '../shared/load.ts'
import { dumpObject, type DumpReport } from '../shared/dump.ts'
import { restoreObject, type RestoreTarget } from '../shared/restore.ts'
import type { ApiEnv } from '../../env.ts'
import { RegistryStore, type SubmissionStatusCode, type NewSubmission, type ReadSummary, type RefusalDetail } from './registry.ts'

export class CardRegistryDO extends DurableObject<Pick<ApiEnv, 'BACKUPS'>> {
  private store: RegistryStore | null = null

  private shard(shard: number): RegistryStore {
    if (!this.store) this.store = new RegistryStore(durableSql(this.ctx.storage), shard)
    else if (this.store.shard !== shard) throw new Error(`registry: this is shard ${this.store.shard}, not ${shard}`)
    return this.store
  }

  async get(shard: number, no: number) { return this.shard(shard).get(no) }
  async byLink(shard: number, linkHash: string) { return this.shard(shard).byLink(linkHash) }
  async record(shard: number, submission: NewSubmission) { return this.shard(shard).record(submission, Date.now()) }
  async setStatus(shard: number, no: number, status: SubmissionStatusCode, reason: string | null, actor: string | null = null,
    detail: RefusalDetail | null = null) {
    this.shard(shard).setStatus(no, status, reason, Date.now(), actor, detail)
    return this.shard(shard).get(no)
  }
  async dismiss(shard: number, no: number, actor: string) { this.shard(shard).dismiss(no, actor, Date.now()) }
  async restoreImage(shard: number, no: number) { this.shard(shard).restoreImage(no, Date.now()) }
  async markErased(shard: number, nos: number[], now = Date.now()) { this.shard(shard).markErased(nos, now) }
  async recordRead(shard: number, no: number, read: ReadSummary) { this.shard(shard).recordRead(no, read, Date.now()) }
  async setPlaced(shard: number, no: number, uid: number, resonator: number, build: string) {
    this.shard(shard).setPlaced(no, uid, resonator, build, Date.now())
  }
  async block(shard: number, no: number, actor: string) { return this.shard(shard).block(no, actor, Date.now()) }
  async readUid(shard: number, no: number) { return this.shard(shard).readUid(no) }
  async refusedImages(shard: number, before: number, limit: number, reasons: readonly string[]) {
    return this.shard(shard).refusedImages(before, limit, reasons)
  }
  async stuckPending(shard: number, before: number, limit: number) { return this.shard(shard).stuckPending(before, limit) }
  async refusals(shard: number, since: number, reasons: readonly string[], limit: number, open = false) {
    return this.shard(shard).refusals(since, reasons, limit, open)
  }
  // copies another deployment's shard, one part at a time (leaderboard/features/devdata/transfer.ts)
  async loadPart(shard: number, part: LoadPart) {
    this.store = null
    return loadPart(this.ctx.storage, part, 'cards', { key: 'shard', value: shard })
  }
  // copies the shard to the backup bucket below `prefix` (leaderboard/features/upkeep/backups.ts)
  async backUp(shard: number, prefix: string): Promise<DumpReport> {
    this.shard(shard)
    return dumpObject(this.ctx.storage, this.env.BACKUPS!, prefix)
  }
  // sets the shard to restore at its next start and returns the undo bookmark; `restart` then starts it
  // (leaderboard/features/service/recovery.ts)
  async restoreTo(shard: number, target: RestoreTarget): Promise<{ undo: string; next: number }> {
    const next = this.shard(shard).next()
    return { ...await restoreObject(this.ctx.storage, target), next }
  }
  // after the restart: submission numbers continue from `next`
  async resumeAt(shard: number, next: number): Promise<void> { this.shard(shard).resumeAt(next) }
  async restart(shard: number): Promise<void> { this.ctx.abort(`registry shard ${shard} restarts for a restore`) }
  async history(shard: number, no: number) { return { events: this.shard(shard).events(no), reads: this.shard(shard).reads(no) } }
}
