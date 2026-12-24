/*
  Author: Runor Ewhro
  description: one resonator's board as a Durable Object (idFromName of the resonator id). store.ts runs the board
               rules in one SQLite transaction per write; this class answers the board's rpc methods, syncs rulesets
               from D1, and starts the alarm, whose passes, scoring messages and rollout budget are in alarm.ts.
*/

import { DurableObject } from 'cloudflare:workers'
import { formatBuildId } from '../../platform/shared/ids.ts'
import type { CellRef } from '../shared/messages.ts'
import { durableSql } from '../../platform/shared/sql.ts'
import { loadPart, type LoadPart } from '../shared/load.ts'
import { dumpObject, type DumpReport } from '../shared/dump.ts'
import { restoreObject, type RestoreTarget } from '../shared/restore.ts'
import { measured } from './pace.ts'
import { BoardStore } from './store.ts'
import { fromQ } from '../shared/score.ts'
import { sha256Hex } from '../../platform/shared/hash.ts'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { matchWeapons, weaponStatsOf } from './weaponMatch.ts'
import * as reads from './reads.ts'
import { NO_FILTER } from './rank.ts'
import type {
  CellDef, CellResult, ErCursor, ErRange, FacetPick, JobOrder, Lane, PlaceInput, PlaceResult, PlayerFacts,
  RecordAck, RescoreRequest, SeedInput, SeedPlaced, SrFilter, WeaponMatch,
} from '../shared/board.ts'
import { toBase64 } from '../../platform/shared/codec.ts'
import type { CellDetail } from '../shared/detail.ts'
import { detailKey, rulesetKey, rulesetObject } from '../shared/r2.ts'
import { frozen } from '../../platform/shared/status.ts'
import { CELL_STATUS, JOB, STATE } from './model.ts'
import type { SampleCover } from './sample.ts'
import { Fills } from './fills.ts'
import { BoardWork, SOON_MS, STALL_MS, type BoardEnv } from './alarm.ts'

// interval of the board's D1 catalog sync (go-lives, rollouts, cancellations)
const CATALOG_MS = 30_000
// builds with errors restarted per board and call (lb rescore --errors)
const ERRORED_SLICE = 300
// how often a frozen board checks whether the freeze ended
const FROZEN_MS = 60_000

interface CatalogRuleset {
  rs: number
  id: string
  // live, or rolling (scored by a rollout)
  state: 'live' | 'rolling'
  // for a rollout: the ruleset whose scores the scorer may reuse, or null (leaderboard/scorer/reuse.ts)
  reuse_from: number | null
}

export class BoardDO extends DurableObject<BoardEnv> {
  private store: BoardStore | null = null
  private catalogAt = 0
  private readonly fills = new Fills(this.env)
  // the alarm's passes, the scoring messages and the rollout budget (alarm.ts)
  private readonly work = new BoardWork(this.env, this.ctx.storage, this.fills)

  private send(orders: JobOrder[]): Promise<void> {
    return this.work.send(this.store, orders)
  }

  private wake(): Promise<void> {
    return this.work.wake(this.store)
  }

  private board(resonator: number): BoardStore {
    if (!this.store) this.store = new BoardStore(durableSql(this.ctx.storage), resonator)
    else if (this.store.resonator !== resonator) throw new Error(`board: this is ${this.store.resonator}'s board, not ${resonator}'s`)
    return this.store
  }

  // catalog

  // syncs the board's rulesets with D1 at most every CATALOG_MS unless forced: installs live and rolling rulesets (with
  // this resonator's cells), activates new live ones, and drops cancelled rollouts
  async syncCatalog(resonator: number, { force = false } = {}): Promise<void> {
    const store = this.board(resonator)
    const now = Date.now()
    if (!force && now - this.catalogAt < CATALOG_MS) return
    // a reusing rollout offers old scores from the replaced ruleset per cell (cellsOf), and the scorer checks each
    // score's reads
    const { results } = await this.env.DB.prepare(`SELECT r.no AS rs, r.id, CASE WHEN r.status = 'live' THEN 'live' ELSE 'rolling' END AS state,
        CASE WHEN o.keep = 'reuse' THEN f.no END AS reuse_from
      FROM rulesets r LEFT JOIN rollouts o ON o.ruleset_id = r.id AND o.status = 'scoring' LEFT JOIN rulesets f ON f.id = o.from_ruleset
      WHERE r.status = 'live' OR o.ruleset_id IS NOT NULL`).all<CatalogRuleset>()
    const carried = await this.carriedHere(resonator)
    for (const ruleset of results) {
      // a carried board (leaderboard/features/rulesets/carry.ts) installs nothing during the rollout, and go-live renames its live
      // tables to the new ruleset; a board whose cells differ from the compared ones installs it as any other
      if (!store.ruleset(ruleset.rs) && store.liveRs != null && carried.get(ruleset.id) === store.liveRs) {
        const cells = await this.cellsOf(ruleset.rs, resonator)
        if (store.catalog.carries(cells)) {
          if (ruleset.state === 'live') {
            // a carry waits for a running entries rebuild, whose state names its rulesets, and the board serves the old tables
            // meanwhile
            if (!store.catalog.carryReady()) continue
            store.catalog.carryLive({ rs: ruleset.rs, id: ruleset.id, cells, reuseFrom: null,
              weaponMatch: await this.weaponMatchOf(ruleset.id, cells) }, now)
          }
          continue
        }
        console.warn('carry refused', JSON.stringify({ resonator, ruleset: ruleset.id, reason: 'cells differ' }))
      }
      if (!store.ruleset(ruleset.rs)) {
        const cells = await this.cellsOf(ruleset.rs, resonator)
        // skip a ruleset that does not score this resonator
        if (!cells.length) continue
        store.catalog.installRuleset({ rs: ruleset.rs, id: ruleset.id, cells, reuseFrom: ruleset.reuse_from,
          weaponMatch: await this.weaponMatchOf(ruleset.id, cells) }, now, { live: ruleset.state === 'live' })
      }
      // read the weapon match for a ruleset installed while its catalog was unreadable
      const info = store.ruleset(ruleset.rs)
      if (info && info.weaponMatch == null) {
        const match = await this.weaponMatchOf(ruleset.id, [...info.cells.values()])
        if (match) store.catalog.setWeaponMatch(ruleset.rs, match)
      }
      if (ruleset.state === 'live' && store.liveRs !== ruleset.rs) store.catalog.goLive(ruleset.rs, now)
    }
    const wanted = new Set(results.map((ruleset) => ruleset.rs))
    for (const info of store.activeRulesets()) if (info.rs !== store.liveRs && !wanted.has(info.rs)) store.catalog.cancelRuleset(info.rs, now)
    this.catalogAt = now
    await this.wake()
  }

  // the board weapons that off-board build weapons rank on, from the ruleset package's weapon catalog (hash checked
  // against the manifest); null when the catalog cannot be read, retried at the next sync
  private async weaponMatchOf(rulesetId: string, cells: CellDef[]): Promise<WeaponMatch | null> {
    try {
      const manifestObject = await this.env.LB_DATA.get(rulesetKey(rulesetId, 'manifest.json'))
      if (!manifestObject) return null
      const manifest = await manifestObject.json<RulesetManifest>()
      const path = `${manifest.files.gameData.replace(/\/?$/, '/')}weapons/catalog.json`
      const object = await rulesetObject(this.env.LB_DATA, rulesetId, path, manifest)
      if (!object) return null
      const bytes = new Uint8Array(await object.arrayBuffer())
      if (await sha256Hex(bytes) !== manifest.hashes[path]?.sha256) throw new Error(`${path} does not match the manifest`)
      return matchWeapons(weaponStatsOf(JSON.parse(new TextDecoder().decode(bytes))), cells.map((cell) => cell.weaponId))
    } catch (error) {
      console.warn('weapon match unread', JSON.stringify({ ruleset: rulesetId, error: String(error) }))
      return null
    }
  }

  // the rulesets this board is carried to, by id, each with the number of its source ruleset
  private async carriedHere(resonator: number): Promise<Map<string, number>> {
    const { results } = await this.env.DB.prepare(`SELECT c.ruleset_id AS id, f.no AS rs FROM rollout_carry c
        JOIN rollouts o ON o.ruleset_id = c.ruleset_id JOIN rulesets f ON f.id = o.from_ruleset
      WHERE c.resonator_id = ? AND o.status IN ('scoring', 'done')`).bind(String(resonator)).all<{ id: string; rs: number }>()
    return new Map(results.map((row) => [row.id, row.rs]))
  }

  private async cellsOf(rs: number, resonator: number): Promise<CellDef[]> {
    // whether a rollout may offer the cell's old score (reuse). 1: the same scorer code, or a new scorer whose check on
    // the scenario found every sample alike (leaderboard/features/rulesets/checks.ts checkVerdict); 2, by program: every sample
    // with an unchanged program alike; 0: scored again
    const { results } = await this.env.DB.prepare(`SELECT s.cell, substr(s.id, length(s.ruleset_id) + 2) AS key, s.team_id, s.team_key,
        s.team_rank, s.weapon_id, s.weapon_rank, s.weapon_role, s.members,
        CASE WHEN o.ruleset_id IS NULL OR f.scorer = r.scorer OR (c.samples > 0 AND c.differing = 0) THEN 1
          WHEN c.same_program > 0 AND c.program_differing = 0 THEN 2 ELSE 0 END AS reuse
      FROM scenarios s JOIN rulesets r ON r.no = s.rs
        LEFT JOIN rollouts o ON o.ruleset_id = r.id AND o.status = 'scoring' LEFT JOIN rulesets f ON f.id = o.from_ruleset
        LEFT JOIN ruleset_check_scenarios c ON c.ruleset_id = r.id AND c.from_ruleset = o.from_ruleset AND c.scorer = r.scorer
          AND c.key = substr(s.id, length(s.ruleset_id) + 2)
      WHERE s.rs = ? AND s.resonator_id = ? ORDER BY s.cell`)
      .bind(rs, String(resonator)).all<{ cell: number; key: string; team_id: string; team_key: string; team_rank: number; weapon_id: string
        weapon_rank: number; weapon_role: string; members: string; reuse: number }>()
    return results.map((row) => ({ cell: row.cell, key: row.key, teamId: row.team_id, teamKey: row.team_key, teamRank: row.team_rank,
      weaponId: Number(row.weapon_id), weaponRank: row.weapon_rank, weaponRole: row.weapon_role, members: JSON.parse(row.members) as string[],
      reuse: row.reuse === 2 ? 'program' : row.reuse === 1 }))
  }

  // writes

  async place(resonator: number, input: PlaceInput): Promise<PlaceResult> {
    await this.syncCatalog(resonator)
    const result = this.board(resonator).builds.place(input)
    await this.send(result.jobs)
    await this.wake()
    return result
  }

  // records results, and stages the cells that reuse messages returned for scoring (`rescore`) for group scoring
  async recordScores(resonator: number, results: CellResult[], rescore: RescoreRequest[] = []): Promise<RecordAck[]> {
    const store = this.board(resonator)
    const { result: outcome, ms } = await measured(() => store.scoring.recordScores(results, Date.now(), rescore))
    this.work.meter.busyMs += ms
    if (rescore.length) await this.work.sendGroups(store)
    await this.wake()
    return outcome.acks
  }

  async syncPlayer(resonator: number, facts: PlayerFacts): Promise<void> {
    this.board(resonator).builds.syncPlayer(facts)
    await this.wake()
  }

  async setOwnerHidden(resonator: number, local: number, uid: number, hidden: boolean): Promise<boolean> {
    const done = this.board(resonator).builds.setOwnerHidden(local, uid, hidden, Date.now())
    await this.wake()
    return done
  }

  // deletes a build for its owner (uid given) or hides it for staff; returns the build before the change, or null
  async endBuild(resonator: number, local: number, state: 'deleted' | 'hidden', actor: string, uid?: number) {
    const build = this.board(resonator).builds.endBuild(local, state, actor, Date.now(), uid == null ? {} : { uid })
    await this.wake()
    return build ? { uid: build.uid, card: build.card } : null
  }

  async restoreBuild(resonator: number, local: number, actor: string): Promise<boolean> {
    await this.syncCatalog(resonator)
    const orders = this.board(resonator).builds.restoreBuild(local, actor, Date.now())
    if (orders) await this.send(orders)
    await this.wake()
    return orders != null
  }

  // rescores builds on a ruleset (a moderator request) on the given lane: named builds, 'all' as a paced bulk-lane walk
  // (store.startRescoreWalk), or 'errors', at most a slice of the builds with an error per call
  async rescore(resonator: number, rs: number, which: number[] | 'all' | 'errors', lane: Lane): Promise<number> {
    await this.syncCatalog(resonator, { force: true })
    const store = this.board(resonator)
    // a carried board has no tables for the rolling ruleset, so its live scores count
    if (!store.ruleset(rs)) return 0
    if (which === 'all') {
      const count = store.walker.startRescoreWalk(rs)
      await this.send(store.walker.rescoreSlice(rs, this.work.sliceRows('walk'), Date.now()))
      await this.wake()
      return count
    }
    const orders: JobOrder[] = []
    for (const local of which === 'errors' ? store.jobs.erroredBuilds(rs, ERRORED_SLICE) : which) {
      const order = store.jobs.restartJob(rs, local, lane, Date.now())
      if (order) orders.push(order)
    }
    await this.send(orders)
    await this.wake()
    return orders.length
  }

  // test data

  // a chunk of a seed batch's builds (leaderboard/features/devdata/seed.ts): written builds are added with their scores, and the
  // rest go to the scorer on the bulk lane as a paced walk (store.walkSlice 'fill')
  async seed(resonator: number, input: SeedInput): Promise<SeedPlaced> {
    await this.syncCatalog(resonator, { force: true })
    const store = this.board(resonator)
    const placed = store.seeds.seed(input)
    await this.send(placed.orders)
    // run the first slice of the fill walk for unscored builds
    await this.work.walk(store)
    await this.wake()
    return { ...placed, orders: [] }
  }

  // marks a seed batch complete, for the alarm to write its entries a slice at a time (store.rebuildEntries); returns
  // whether entries remain
  async finishSeeds(resonator: number): Promise<boolean> {
    const store = this.board(resonator)
    if (!store.rebuild.entriesStale()) return false
    store.rebuild.hurryEntries()
    await this.wake()
    return true
  }

  // a seed batch to remove: its builds and players on this board, and the detail objects of its scored builds
  async purgeSeeds(resonator: number, range: [number, number], uids: [number, number]): Promise<{ builds: number; players: number }> {
    const store = this.board(resonator)
    const purged = store.seeds.purgeSeeds(range, uids)
    const keys = [...new Set(purged.detail.map((row) => detailKey(row.rulesetId, resonator, formatBuildId({ resonator, local: row.local }))))]
    for (let start = 0; start < keys.length; start += 1000) await this.env.LB_DATA.delete(keys.slice(start, start + 1000))
    await this.wake()
    return { builds: purged.builds, players: purged.players }
  }

  // reads

  // a page at an offset, or from a cursor with an Energy Regen range (reads.erPage); 'pending' while the board's bands
  // are being rebuilt
  async page(resonator: number, query: { pick?: FacetPick; filter?: SrFilter; offset: number; limit: number; er?: ErRange
    after?: ErCursor | null }) {
    await this.syncCatalog(resonator)
    const store = this.board(resonator)
    const read = query.er ? reads.erPage(store, { ...query, er: query.er, after: query.after ?? null }) : reads.page(store, query)
    if (read === 'pending') return read
    const page = read
    // fill the page's lean rows with breakdowns, for the row hover and build page
    const live = store.liveRs
    if (page && live != null && this.env.SCORER) {
      const lean = store.scoring.leanCells(live, page.rows.map((row) => ({ local: row.local, cell: row.cell })))
      for (const { local, cell } of lean) this.fills.want({ rs: live, local, cell })
      if (lean.length) await this.soon()
    }
    return page
  }

  // one lean cell's breakdown for a build page or cell detail, filled by this call or a fill in progress; null when the
  // cell is not lean or the fill failed
  async fillCell(resonator: number, local: number, key: string): Promise<CellDetail | null> {
    await this.syncCatalog(resonator)
    const store = this.board(resonator)
    const live = store.liveRs
    const info = live != null ? store.ruleset(live) : null
    const cell = info ? [...info.cells.entries()].find(([, def]) => def.key === key)?.[0] : undefined
    if (live == null || cell == null || !this.env.SCORER) return null
    return (await this.fills.fill(store, [{ rs: live, local, cell }])).get(`${live}:${local}:${cell}`) ?? null
  }

  // schedule the alarm for the waiting fills
  private async soon(): Promise<void> {
    const at = Date.now() + SOON_MS
    const current = await this.ctx.storage.getAlarm()
    if (current == null || current > at) await this.ctx.storage.setAlarm(at)
  }





  async counts(resonator: number, filter?: SrFilter) {
    await this.syncCatalog(resonator)
    return reads.counts(this.board(resonator), filter)
  }

  async field(resonator: number) {
    await this.syncCatalog(resonator)
    const store = this.board(resonator)
    const live = store.liveRs
    if (live == null) return null
    return { rulesetId: store.ruleset(live)!.id, total: store.rank(live).total(0), field: reads.field(store, live) }
  }

  // the stat sample of the list selected by a team, weapon, server and sequence filter
  async sample(resonator: number, query: { pick?: FacetPick; filter?: SrFilter }) {
    await this.syncCatalog(resonator)
    const store = this.board(resonator)
    const live = store.liveRs
    const info = live == null ? undefined : store.ruleset(live)
    if (!info) return null
    const facet = reads.facetOf(info, query.pick ?? { team: null, weapon: null })
    if (facet == null) return { rulesetId: info.id, total: 0, sample: [] }
    const filter = query.filter ?? NO_FILTER
    return { rulesetId: info.id, total: store.rank(info.rs).total(facet, filter), sample: reads.statSample(store, info.rs, facet, filter) }
  }

  // a board's opening read: its first page, field, counts and whole-board sample in one call (GET /boards/:id/view)
  async view(resonator: number, query: { offset: number; limit: number }) {
    const [page, field, counts, sample] = [await this.page(resonator, query), await this.field(resonator), await this.counts(resonator),
      await this.sample(resonator, {})]
    // the opening page has no Energy Regen range, so it has no pending state
    return page && page !== 'pending' && field && counts && sample ? { page, field, counts, sample } : null
  }

  async build(resonator: number, local: number) {
    await this.syncCatalog(resonator)
    return reads.buildView(this.board(resonator), local)
  }

  // a build's submission and stored snapshot in any state, for staff to inspect and edit
  async buildRecord(resonator: number, local: number): Promise<{ uid: number; card: string; snap: Uint8Array; snapHash: string; state: number; verified: boolean } | null> {
    const build = this.board(resonator).build(local)
    return build ? { uid: build.uid, card: build.card, snap: build.snap, snapHash: build.snap_h, state: build.state, verified: build.verified === 1 } : null
  }

  async setVerified(resonator: number, local: number, verified: boolean, actor: string): Promise<boolean> {
    const done = this.board(resonator).builds.setVerified(local, verified, actor, Date.now())
    await this.wake()
    return done
  }

  async editSnapshot(resonator: number, local: number, snap: Uint8Array, snapHash: string, expect: string, actor: string, fields: string[]) {
    const done = this.board(resonator).builds.editSnapshot(local, snap, snapHash, expect, actor, fields, Date.now())
    await this.wake()
    return done
  }

  // loads a copy of another deployment's board, one part at a time (leaderboard/features/devdata/transfer.ts); the final part opens
  // the board and schedules its alarm, which syncs its rulesets with D1
  async loadPart(resonator: number, part: LoadPart): Promise<number> {
    this.store = null
    const rows = loadPart(this.ctx.storage, part, 'builds', { key: 'resonator', value: resonator })
    if (part.step === 'end') {
      this.board(resonator)
      await this.wake()
    }
    return rows
  }

  // a re-read placed its submission as another build: remove the earlier build unless another submission belongs to it
  async retireCardBuild(resonator: number, local: number, submission: string): Promise<boolean> {
    const store = this.board(resonator)
    if (store.build(local)?.card !== submission) return false
    const ended = store.builds.endBuild(local, 'deleted', 'system:reread', Date.now()) != null
    await this.wake()
    return ended
  }

  // the standings of builds by local id, read by profiles and the feed
  async standings(resonator: number, locals: number[]) {
    const store = this.board(resonator)
    return locals.map((local) => reads.rowView(store, local))
  }

  async playerBuilds(resonator: number, uid: number, withHidden: boolean) {
    const store = this.board(resonator)
    return reads.playerBuilds(store, uid, { withHidden }).map((standing) => reads.rowView(store, standing.local)!)
  }

  async cardBuild(resonator: number, submission: string) {
    const store = this.board(resonator)
    const [build] = store.buildsOfSubmission(submission)
    return build ? reads.standing(store, build.id) : null
  }

  // a ruleset's jobs here by status, or null when the board has not installed it
  async jobs(resonator: number, rulesetId: string, { force = false } = {}) {
    await this.syncCatalog(resonator, { force })
    const store = this.board(resonator)
    const info = store.rulesetById(rulesetId)
    if (!info) {
      // a carried board reports the live ruleset's jobs as the new one's until go-live renames them, and is complete when
      // none is scoring
      const from = (await this.carriedHere(resonator)).get(rulesetId)
      if (from == null || from !== store.liveRs) return null
      const counts = store.jobs.jobCounts(from)
      // its errors are the live ruleset's, unchanged by go-live
      return { ...counts, errored: 0, builds: store.jobs.keptBuilds(), settled: counts.scoring === 0, carried: true }
    }
    return { ...store.jobs.jobCounts(info.rs), errored: store.jobs.erroredCount(info.rs), builds: store.jobs.keptBuilds(), settled: store.walker.rulesetSettled(info.rs), carried: false }
  }

  // a check's draw (leaderboard/features/rulesets/checks.ts, store.sampleScores): ok scores of the ruleset per named scenario,
  // chosen to cover the gear of the board's builds without the `avoid` gear, each with its build's packed snapshot;
  // `eligible` counts the source builds
  async samples(resonator: number, rulesetId: string, keys: string[], draw: { per: number; max: number; cover: SampleCover; avoidEchoes: string[]; avoidSets: number[] }) {
    const store = this.board(resonator)
    const info = store.rulesetById(rulesetId)
    const cells = info ? [...info.cells.values()].filter((cell) => keys.includes(cell.key)) : []
    if (!info || !cells.length) return { eligible: 0, rows: [] as Array<{ local: number; key: string; snap: string }> }
    return store.scoring.sampleScores(info.rs, cells.map((cell) => cell.cell), { per: draw.per, max: draw.max, cover: draw.cover,
      avoid: { echoes: new Set(draw.avoidEchoes), sets: new Set(draw.avoidSets) } })
  }

  // one stored score in a sample check's form, or null when it is ineligible
  async storedCell(resonator: number, rulesetId: string, local: number, key: string) {
    const store = this.board(resonator)
    const info = store.rulesetById(rulesetId)
    const cell = info && [...info.cells.values()].find((entry) => entry.key === key)
    if (!info || !cell) return null
    const build = store.build(local)
    const job = store.job(info.rs, local)
    const row = build?.state === STATE.active && job?.status === JOB.scored ? store.scoreOf(info.rs, local, cell.cell) : null
    if (!row || row.status !== CELL_STATUS.ok) return null
    const stats = store.sql.first<{ stats: Uint8Array }>(`SELECT stats FROM w${info.rs} WHERE build = ? AND weapon = ?`, local, cell.weaponId)
    return { status: 'ok' as const, score: row.q == null ? null : fromQ(row.q), damage: row.damage, flags: row.flags,
      reason: store.reasonText(row.reason), stats: stats ? toBase64(stats.stats) : null, detailId: store.details.detailIdOf(info.rs, local) ?? rulesetId }
  }

  // the scoring times recorded here since `since` (stored for 14 days), each with its scenario key (staff timings)
  async timings(resonator: number, since: number) {
    return this.board(resonator).sql.all<{ key: string | null; lane: number; runner: string; status: number; ms: number; wall_ms: number | null
      stages: string | null; anchor: string | null }>(`SELECT c.key, t.lane, t.runner, t.status, t.ms, t.wall_ms, t.stages, t.anchor FROM timings t
      LEFT JOIN cells c ON c.rs = t.rs AND c.cell = t.cell WHERE t.at >= ?`, since)
  }

  // a build's lifecycle events on this board, oldest first (staff history)
  async events(resonator: number, local: number) {
    return this.board(resonator).sql.all<{ at: number; kind: string; actor: string | null; data: string | null }>(
      `SELECT at, kind, actor, data FROM events WHERE build = ? ORDER BY at`, local)
  }

  async ver(resonator: number): Promise<number> {
    return this.board(resonator).ver
  }

  async health(resonator: number) {
    const store = this.board(resonator)
    return {
      resonator, ver: store.ver, stageVer: store.stageVer, live: store.liveRs, budget: this.work.budget,
      rulesets: store.activeRulesets().map((info) => ({ rs: info.rs, id: info.id, state: info.state, cells: info.cells.size,
        listed: store.rank(info.rs).total(0), settled: store.walker.rulesetSettled(info.rs),
        // the state of a rollout's entries: waiting for its walk, being written, or written
        entries: store.rebuild.deferredRulesets().includes(info.rs) ? 'deferred' : store.rebuild.entriesWaiting(info.rs) ? 'writing' : 'ready' })),
      builds: store.jobs.keptBuilds(),
      outbox: store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`)!.n,
      openJobs: store.jobs.hasOpenJobs(),
      bytes: this.ctx.storage.sql.databaseSize,
      ...this.scoreDefects(store),
    }
  }

  // live-ruleset cells that failed to score, and scores above the perfect build (an anchor defect)
  private scoreDefects(store: BoardStore) {
    const rs = store.liveRs
    const info = rs == null ? null : store.ruleset(rs)
    if (rs == null || !info) return { errorRows: 0, overPerfect: { n: 0, scores: [] as Array<{ buildId: string; scenarioId: string; score: number }> } }
    const { errorRows, over, overTop } = store.scoring.scoreDefects(rs)
    const scores = overTop.map((row) => ({ buildId: formatBuildId({ resonator: store.resonator, local: row.build }),
      scenarioId: `${info.id}:${info.cells.get(row.cell)?.key ?? row.cell}`, score: fromQ(row.q) }))
    return { errorRows, overPerfect: { n: over, scores } }
  }

  // alarm

  async alarm(): Promise<void> {
    // a frozen service runs no background work, so a restore of D1 or a board sees no writes (platform/shared/status.ts)
    if (await frozen(this.env, Date.now())) {
      await this.ctx.storage.setAlarm(Date.now() + FROZEN_MS)
      return
    }
    const resonator = await this.ctx.storage.sql.exec(`SELECT v FROM meta WHERE k = 'resonator'`).toArray()[0]?.v as number | undefined
    if (resonator == null) return
    const store = this.board(resonator)
    await this.syncCatalog(resonator)
    await this.work.run(store)
  }

  // after a go-live, for the governor: switch the board to the new ruleset, read its first page and counts once so
  // they are in memory before players return, and return the remaining work (standings, D1 changes, retired tables)
  async cutover(resonator: number): Promise<{ live: string | null; standings: boolean; outbox: number; retiring: boolean }> {
    await this.syncCatalog(resonator, { force: true })
    const store = this.board(resonator)
    const live = store.liveRs
    if (live != null) {
      reads.page(store, { rs: live, offset: 0, limit: 25 })
      store.rank(live).total(0)
    }
    await this.wake()
    return { live: live == null ? null : store.ruleset(live)!.id, standings: store.standings.standingsPending(),
      outbox: store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`)!.n, retiring: store.catalog.retiring() }
  }

  // the upkeep pass on demand (maintenance, local dev's startup): `stallMs` 0 resumes every open job
  async upkeep(resonator: number, stallMs = STALL_MS, { resend = false }: { resend?: boolean } = {}) {
    const store = this.board(resonator)
    if (resend) store.standings.startResend()
    await this.syncCatalog(resonator, { force: true })
    await this.work.flushDetail(store)
    await this.work.rollOut(store)
    const report = await this.work.sweep(store, Date.now(), stallMs)
    store.standings.resummarize()
    await this.work.flushOutbox(store)
    await this.wake()
    return { ...report, outbox: store.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`)!.n, resending: store.standings.resending() }
  }

  // copies the board to the backup bucket below `prefix` (leaderboard/features/upkeep/backups.ts)
  async backUp(resonator: number, prefix: string): Promise<DumpReport> {
    this.board(resonator)
    return dumpObject(this.ctx.storage, this.env.BACKUPS!, prefix)
  }

  // sets the board to restore at its next start and returns the undo bookmark and the next unused build id; `restart`
  // then starts it, and `restored` resumes it
  // (leaderboard/features/service/recovery.ts)
  async restoreTo(resonator: number, target: RestoreTarget): Promise<{ undo: string; next: number }> {
    const next = this.board(resonator).meta<number>('next_local') ?? 1
    return { ...await restoreObject(this.ctx.storage, target), next }
  }

  // after the restart: ids continue from `next`, and the board sends D1 its rows again. returns its players' uids
  async restored(resonator: number, next: number): Promise<number[]> {
    const uids = this.board(resonator).standings.restored(next)
    await this.wake()
    return uids
  }

  async syncPlayers(resonator: number, facts: PlayerFacts[]): Promise<void> {
    const store = this.board(resonator)
    store.write(() => { for (const player of facts) store.builds.syncPlayer(player) })
    await this.wake()
  }

  async restart(resonator: number): Promise<void> {
    this.ctx.abort(`board ${resonator} restarts for a restore`)
  }

  // record a dead-lettered cell as an error row, which finishes the job when it is the last cell
  async deadCell(resonator: number, message: Pick<CellRef, 'rs' | 'local' | 'gen' | 'cell'>): Promise<RecordAck> {
    const store = this.board(resonator)
    const info = store.ruleset(message.rs)
    const cell = info?.cells.get(message.cell)
    if (!cell) return 'stale'
    const [ack] = store.scoring.recordScores([{ rs: message.rs, local: message.local, gen: message.gen, cell: message.cell, status: 'error',
      score: null, damage: null, dpr: null, flags: 0, reason: 'dead_lettered', weapon: cell.weaponId, stats: null, detail: null }], Date.now()).acks
    await this.wake()
    return ack
  }

}
