/*
  Author: Runor Ewhro
  description: detail objects: staged cell details of finished jobs for the alarm to write to R2, and the paced purge
               of a retired ruleset's objects.
*/


import type { BoardStore } from './store.ts'
import { JOB } from './model.ts'

export class Details {
  constructor(private readonly board: BoardStore) {}

  // a finished job's staged cell detail, by cell, for its R2 object
  stagedDetail(rs: number, local: number): Map<number, string> {
    if (!this.board.rulesets.has(rs)) return new Map()
    return new Map(this.board.sql.all<{ cell: number; body: string }>(`SELECT cell, body FROM d${rs} WHERE build = ?`, local)
      .map((row) => [row.cell, row.body]))
  }

  // clears a job's staging once its R2 object is written, except a restarted job's
  detailWritten(rs: number, local: number, gen: number, now: number): void {
    if (!this.board.rulesets.has(rs)) return
    this.board.atomic(() => {
      const job = this.board.job(rs, local)
      if (!job || job.gen !== gen || job.status === JOB.scoring) return
      this.board.sql.run(`DELETE FROM d${rs} WHERE build = ?`, local)
      this.board.sql.run(`UPDATE j${rs} SET detail_at = ? WHERE build = ?`, now, local)
      // bump the version, because a build page cached before the detail object was written lacks the best cell's split;
      // a rolling ruleset's detail is not served yet, so it moves only the staged version
      if (rs === this.board.live) this.board.setMeta('ver', this.board.ver + 1)
      else this.board.setMeta('stage_ver', this.board.stageVer + 1)
    })
  }

  // finished jobs with no detail object written
  pendingDetail(limit = 50): Array<{ rs: number; local: number; gen: number }> {
    const out: Array<{ rs: number; local: number; gen: number }> = []
    for (const rs of this.board.rulesets.keys()) {
      for (const row of this.board.sql.all<{ build: number; gen: number }>(`SELECT build, gen FROM j${rs}
        WHERE status <> 0 AND detail_at IS NULL LIMIT ?`, limit - out.length)) out.push({ rs, local: row.build, gen: row.gen })
      if (out.length >= limit) break
    }
    return out
  }

  // ended rulesets with detail objects left in R2
  detailPurges(): string[] {
    return JSON.parse(this.board.meta<string>('detail_purge') ?? '[]') as string[]
  }

  // deletes every detail object of the ruleset on this board
  detailPurged(id: string): void {
    this.board.atomic(() => {
      this.board.setMeta('detail_purge', JSON.stringify(this.detailPurges().filter((entry) => entry !== id)))
      this.board.setMeta('detail_purge_after', null)
    })
  }

  // the last R2 key listed by the purge in progress, where its next listing starts
  detailPurgeAfter(): string | null {
    return this.board.meta<string>('detail_purge_after') ?? null
  }

  detailPurgeProgress(after: string): void {
    this.board.atomic(() => this.board.setMeta('detail_purge_after', after))
  }

  queueDetailPurge(id: string): void {
    const queued = this.detailPurges()
    if (!queued.includes(id)) this.board.setMeta('detail_purge', JSON.stringify([...queued, id]))
  }

  // of the named builds, those with a job that reads ruleset `id`'s detail object
  detailReaders(id: string, locals: number[]): Set<number> {
    const origin = this.board.rsOfId(id)
    const out = new Set<number>()
    if (origin == null || !locals.length) return out
    for (const rs of this.board.rulesets.keys()) {
      for (const row of this.board.sql.all<{ build: number }>(`SELECT build FROM j${rs} WHERE build IN (SELECT value FROM json_each(?))
        AND detail_from = ?`, JSON.stringify(locals), origin)) out.add(row.build)
    }
    return out
  }

  // the ruleset id of a job's detail object: its own, or the earlier one a rollout reused
  detailIdOf(rs: number, local: number): string | null {
    const info = this.board.rulesets.get(rs)
    if (!info) return null
    const from = this.board.job(rs, local)?.detail_from
    return from != null ? this.board.rulesetIdOf(from) : info.id
  }
}
