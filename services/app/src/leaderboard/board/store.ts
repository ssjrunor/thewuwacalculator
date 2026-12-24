/*
  Author: Runor Ewhro
  description: one resonator's board: the write transaction, the row, meta, outbox and event access its parts share,
               and the parts themselves (catalog, builds, jobs, groups, scoring, details, entries, rebuild, walker,
               standings, seeds).
*/

// every write is one SQLite transaction (write), which also adds the D1 changes to the outbox
// every stored build is scored, and each job's ranked cell (model.ts rankedCell) is picked once, then again only when
//   the rule or the ruleset's weapon match changes
// entries exist for listed builds (active, not hidden, player listed, scored with a ranked cell) on every ruleset
//   they are scored on. they depend on the build's scores and the seq+region key on its job, so a build is unlisted
//   before either changes and relisted after

import { formatBuildId, toGbid } from '../../platform/shared/ids.ts'
import { ensureSchema } from './schema.ts'
import { RankIndex } from './rank.ts'
import type { SqlLike } from '../../platform/shared/sql.ts'
import { readScore, readScores } from './scorePack.ts'
import type { OutboxOp, WeaponMatch } from '../shared/board.ts'
import { Catalog } from './catalog.ts'
import { Builds } from './builds.ts'
import { Jobs } from './jobs.ts'
import { Groups } from './groups.ts'
import { Scoring } from './scoring.ts'
import { Details } from './details.ts'
import { Entries } from './entries.ts'
import { EntryRebuild } from './rebuild.ts'
import { Walker } from './walks.ts'
import { Standings } from './standings.ts'
import { Seeds } from './seeds.ts'
import {
  type BuildRow, type CellInfo, infoOf, type JobRow, type PlayerRow, RULESET, type RulesetInfo, weaponMatchKey,
  type ScoreRow, type WriteScope,
} from './model.ts'

export class BoardStore {
  readonly sql: SqlLike
  readonly resonator: number
  // state shared by the board's parts: the installed rulesets and their rank indexes, the live ruleset's number, and
  // the current write's changes
  rulesets = new Map<number, RulesetInfo>()
  ranks = new Map<number, RankIndex>()
  live: number | null = null
  scope: WriteScope | null = null
  private reasons = new Map<string, number>()

  readonly catalog = new Catalog(this)
  readonly builds = new Builds(this)
  readonly jobs = new Jobs(this)
  readonly groups = new Groups(this)
  readonly scoring = new Scoring(this)
  readonly details = new Details(this)
  readonly entries = new Entries(this)
  readonly rebuild = new EntryRebuild(this)
  readonly walker = new Walker(this)
  readonly standings = new Standings(this)
  readonly seeds = new Seeds(this)

  constructor(sql: SqlLike, resonator: number) {
    this.sql = sql
    this.resonator = resonator
    ensureSchema(sql)
    this.load()
    this.entries.checkRankRule()
  }

  private load(): void {
    this.rulesets.clear()
    this.ranks.clear()
    this.reasons.clear()
    this.live = null
    const stored = this.meta<number>('resonator')
    if (stored == null) this.setMeta('resonator', this.resonator)
    else if (stored !== this.resonator) throw new Error(`board: this storage is resonator ${stored}'s, not ${this.resonator}'s`)
    for (const row of this.sql.all<{ rs: number; id: string; state: number; reuse_from: number | null }>(
      `SELECT rs, id, state, reuse_from FROM rulesets WHERE state IN (${RULESET.rolling}, ${RULESET.live})`)) {
      const cells = this.sql.all<{ cell: number; key: string; team_id: string; team_key: string; team_rank: number; weapon_id: number
        weapon_rank: number; weapon_role: string; members: string; team_facet: number; weapon_facet: number; cell_facet: number; reuse: number }>(
        `SELECT * FROM cells WHERE rs = ? ORDER BY cell`, row.rs).map((cell): CellInfo => ({
        cell: cell.cell, key: cell.key, teamId: cell.team_id, teamKey: cell.team_key, teamRank: cell.team_rank,
        weaponId: cell.weapon_id, weaponRank: cell.weapon_rank, weaponRole: cell.weapon_role, members: JSON.parse(cell.members),
        reuse: cell.reuse === 2 ? 'program' : cell.reuse !== 0, teamFacet: cell.team_facet, weaponFacet: cell.weapon_facet, cellFacet: cell.cell_facet,
      }))
      const match = this.meta<string>(weaponMatchKey(row.rs))
      this.rulesets.set(row.rs, infoOf(row.rs, row.id, row.state, row.reuse_from, cells, match == null ? null : JSON.parse(match) as WeaponMatch))
      this.ranks.set(row.rs, new RankIndex(this.sql, row.rs))
      if (row.state === RULESET.live) this.live = row.rs
    }
    for (const row of this.sql.all<{ code: number; text: string }>(`SELECT code, text FROM reasons`)) this.reasons.set(row.text, row.code)
  }

  meta<T>(key: string): T | null {
    return (this.sql.first<{ v: T }>(`SELECT v FROM meta WHERE k = ?`, key)?.v ?? null) as T | null
  }

  setMeta(key: string, value: number | string | null): void {
    this.sql.run(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v`, key, value)
  }

  // the board's version, incremented by every write readers can see and used in cache keys
  get ver(): number {
    return this.meta<number>('ver') ?? 0
  }

  // incremented by every write readers cannot see (write's `stage`), which leaves cached reads in place
  get stageVer(): number {
    return this.meta<number>('stage_ver') ?? 0
  }

  get liveRs(): number | null {
    return this.live
  }

  ruleset(rs: number): RulesetInfo | undefined {
    return this.rulesets.get(rs)
  }

  rulesetById(id: string): RulesetInfo | undefined {
    for (const info of this.rulesets.values()) if (info.id === id) return info
    return undefined
  }

  // rulesets on which builds are scored and listed: the live one and any rolling one
  activeRulesets(): RulesetInfo[] {
    return [...this.rulesets.values()]
  }

  rank(rs: number): RankIndex {
    const index = this.ranks.get(rs)
    if (!index) throw new Error(`board: ruleset ${rs} is not on this board`)
    return index
  }

  gbid(local: number): number {
    return toGbid({ resonator: this.resonator, local })
  }

  publicId(local: number): string {
    return formatBuildId({ resonator: this.resonator, local })
  }

  // run one write: a transaction, its outbox ops and the version bump; a rollback restores the in-memory state.
  // `stage`, a flag or a function of the write's result, marks a write that changes only what readers do not see (a
  // rolling ruleset's tables, staged cells, send marks): it moves stageVer and leaves ver, under which public reads
  // are cached, unless the write also touched a player, an upload or the outbox
  write<T>(work: () => T, { stage = false }: { stage?: boolean | ((result: T) => boolean) } = {}): T {
    if (this.scope) return work()
    try {
      return this.sql.transaction(() => {
        this.scope = { uids: new Set(), uploads: new Set(), reviews: new Set(), scoring: new Set(), pushed: 0 }
        const result = work()
        this.standings.settle()
        const scope = this.scope
        const hidden = (typeof stage === 'function' ? stage(result) : stage) && scope.pushed === 0 && scope.uids.size === 0
          && scope.uploads.size === 0 && scope.reviews.size === 0 && scope.scoring.size === 0
        if (hidden) this.setMeta('stage_ver', this.stageVer + 1)
        else this.setMeta('ver', this.ver + 1)
        return result
      })
    } catch (error) {
      this.load()
      this.rebuild.rebuildCache = undefined
      throw error
    } finally {
      this.scope = null
    }
  }

  // run bookkeeping without an outbox op or version bump, in its own transaction or the enclosing write
  atomic<T>(work: () => T): T {
    return this.scope ? work() : this.sql.transaction(work)
  }

  push(op: OutboxOp): void {
    if (this.scope) this.scope.pushed += 1
    this.sql.run(`INSERT INTO outbox (op) VALUES (?)`, JSON.stringify(op))
  }

  event(build: number, kind: string, actor: string | null, data: unknown, now: number): void {
    this.sql.run(`INSERT INTO events (build, at, kind, actor, data) VALUES (?, ?, ?, ?, ?)`, build, now, kind, actor,
      data == null ? null : JSON.stringify(data))
  }

  // reason texts are stored once in `reasons` and referenced by code
  reasonCode(text: string | null): number | null {
    if (text == null) return null
    let code = this.reasons.get(text)
    if (code !== undefined) return code
    this.sql.run(`INSERT OR IGNORE INTO reasons (text) VALUES (?)`, text)
    code = this.sql.first<{ code: number }>(`SELECT code FROM reasons WHERE text = ?`, text)!.code
    this.reasons.set(text, code)
    return code
  }

  reasonText(code: number | null): string | null {
    if (code == null) return null
    for (const [text, value] of this.reasons) if (value === code) return text
    const row = this.sql.first<{ text: string }>(`SELECT text FROM reasons WHERE code = ?`, code)
    return row?.text ?? null
  }

  build(local: number): BuildRow | null {
    return this.sql.first<BuildRow>(`SELECT * FROM builds WHERE id = ?`, local)
  }

  player(uid: number): PlayerRow | null {
    return this.sql.first<PlayerRow>(`SELECT * FROM players WHERE uid = ?`, uid)
  }

  job(rs: number, local: number): JobRow | null {
    if (!this.rulesets.has(rs)) return null
    return this.sql.first<JobRow>(`SELECT * FROM j${rs} WHERE build = ?`, local)
  }

  // a build's scores on a ruleset, by cell
  scores(rs: number, local: number): ScoreRow[] {
    return readScores(this.scoreBlob(rs, local))
  }

  // one cell's score, or null
  scoreOf(rs: number, local: number, cell: number): ScoreRow | null {
    const cells = this.scoreBlob(rs, local)
    return cells ? readScore(cells, cell) : null
  }

  // a build's packed scores on a ruleset (scorePack.ts), or null before any cell is scored
  scoreBlob(rs: number, local: number): Uint8Array | null {
    return this.sql.first<{ cells: Uint8Array }>(`SELECT cells FROM s${rs} WHERE build = ?`, local)?.cells ?? null
  }

  // a ruleset's id by its number on this board, ended rulesets included
  rulesetIdOf(rs: number): string {
    return this.sql.first<{ id: string }>(`SELECT id FROM rulesets WHERE rs = ?`, rs)!.id
  }

  // a ruleset's number on this board by id, ended ones included; undefined when it was never installed
  rsOfId(id: string): number | undefined {
    return this.sql.first<{ rs: number }>(`SELECT rs FROM rulesets WHERE id = ?`, id)?.rs
  }

  // the builds a submission created on this board, newest first
  buildsOfSubmission(submission: string): BuildRow[] {
    return this.sql.all<BuildRow>(`SELECT * FROM builds WHERE card = ? ORDER BY id DESC`, submission)
  }
}
