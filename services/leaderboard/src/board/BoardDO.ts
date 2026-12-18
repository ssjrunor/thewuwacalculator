/*
  Author: Runor Ewhro
  description: one resonator's board as a Durable Object (idFromName of the resonator id). store.ts runs the board
               rules in one SQLite transaction per write; this class syncs rulesets from D1, sends scoring messages,
               and runs the alarm (detail objects to R2, outbox to D1, rollout walks, resends and resumes).
*/

import { DurableObject } from 'cloudflare:workers'
import type { ApiEnv } from '../env.ts'
import { applyOutbox } from '../db/projections.ts'
import { formatBuildId, parseBuildId } from '../shared/ids.ts'
import type { CellRef, GroupMessage, JobMessage, ReuseMessage, ScoreMessage } from '../shared/messages.ts'
import { durableSql } from '../shared/sql.ts'
import { loadPart, type LoadPart } from '../shared/load.ts'
import { heavyStep, heavyWait } from './pace.ts'
import { BoardStore } from './store.ts'
import { fromQ } from '../shared/score.ts'
import { sha256Hex } from '../shared/hash.ts'
import type { RulesetManifest } from '@lb/contract/ruleset'
import { matchWeapons, weaponStatsOf } from './weaponMatch.ts'
import * as reads from './reads.ts'
import { NO_FILTER } from './rank.ts'
import type {
  CellDef, CellResult, ErCursor, ErRange, FacetPick, JobOrder, Lane, PlaceInput, PlaceResult, PlayerFacts,
  RecordAck, RescoreRequest, SeedInput, SeedPlaced, SrFilter, WeaponMatch,
} from '../shared/board.ts'
import { gzipJson, toBase64 } from '../shared/codec.ts'
import type { CellDetail, DetailObject } from '../shared/detail.ts'
import { detailKey, detailPrefix, rulesetKey, rulesetObject } from '../shared/r2.ts'
import { CELL_STATUS, GROUP_WAIT_MS, JOB, STATE, WALKS } from './model.ts'
import type { SampleCover } from './sample.ts'
import { Fills } from './fills.ts'

// resend a job's missing cells after this long without a result
export const STALL_MS = 30 * 60_000
// resumes before a job finishes on its scored cells
const MAX_RESUMES = 3
// interval of the board's D1 catalog sync (go-lives, rollouts, cancellations)
const CATALOG_MS = 30_000
// builds a rollout sends per alarm
const ROLLOUT_SLICE = 300
// outbox ops per D1 batch (each op is up to five statements; a batch takes at most a few hundred)
const OUTBOX_BATCH = 120
// delay before the alarm after a write that left pending work
const SOON_MS = 50
// alarm interval while jobs are open
const WATCH_MS = 60_000
// detail objects of an ended ruleset deleted per alarm
const PURGE_SLICE = 500
// age of a stale mark from a written seed batch at which the alarm writes the entries (the tool stopped before
// marking the batch complete)
const SEED_QUIET_MS = 60_000
// builds staged per entry rebuild step (store.rebuildEntries; a sort step copies SORT_ROWS entries)
const REBUILD_BUILDS = 5_000
// players rechecked per go-live step (store.standingsSlice)
const STANDINGS_SLICE = 2_000
// scored builds whose ranked cell is selected again per step (store.rankSlice)
const RANK_SLICE = 1_000
// maximum random delay added before a board that missed its heavy-step turn retries, which spreads the retries of
// waiting boards
const TURN_JITTER_MS = 250

// the board's heavy background tasks, most urgent first, each with a check (wants) and one bounded step (step). an
// alarm runs at most one, on this isolate's heavy-step turn (pace.ts), after the player-facing work (outbox, detail
// objects, scoring messages)
const BACKGROUND: Array<{ name: string; wants: (store: BoardStore, now: number) => boolean; step: (store: BoardStore, now: number) => void }> = [
  // after a go-live: recheck every player's best build on the live ruleset
  { name: 'standings', wants: (store) => store.standings.standingsPending(), step: (store) => { store.standings.standingsSlice(STANDINGS_SLICE) } },
  // at the end of a rollout's walk its entries are written by the rebuild below, which ends the deferral
  { name: 'deferred', wants: (store) => store.rebuild.deferralsDue().length > 0, step: (store) => { store.rebuild.endDeferrals() } },
  // select each scored build's ranked cell again after the ranking rule or a ruleset's weapon match changes
  { name: 'rank', wants: (store) => store.entries.rankPending(), step: (store) => { store.entries.rankSlice(RANK_SLICE) } },
  { name: 'entries', wants: (store, now) => entriesDue(store, now), step: (store) => { store.rebuild.rebuildEntries(1, REBUILD_BUILDS) } },
  { name: 'timings', wants: (store, now) => store.groups.timingsToPrune(now), step: (store, now) => { store.groups.pruneTimings(now) } },
]

// rebuild a stale board's entries once its seed batch is complete or idle
function entriesDue(store: BoardStore, now: number): boolean {
  const stale = store.rebuild.entriesStaleSince()
  return stale != null && stale + SEED_QUIET_MS <= now
}
// a queue send takes 256 KB of messages; the limit here leaves room for the queue's per-message overhead
const SEND_BATCH_BYTES = 240_000

export interface CatalogRuleset {
  rs: number
  id: string
  // live, or rolling (scored by a rollout)
  state: 'live' | 'rolling'
  // for a rollout: the ruleset whose scores the scorer may reuse, or null (scorer/reuse.ts)
  reuse_from: number | null
}

type Env = Pick<ApiEnv, 'LB' | 'LB_DATA' | 'SCORE_QUEUE' | 'SCORE_BULK_QUEUE' | 'LOCAL_SCORER_URL' | 'GROUP_WAIT_MS' | 'SCORER'>


export class BoardDO extends DurableObject<Env> {
  private store: BoardStore | null = null
  private catalogAt = 0
  private readonly fills = new Fills(this.env)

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
    const { results } = await this.env.LB.prepare(`SELECT r.no AS rs, r.id, CASE WHEN r.status = 'live' THEN 'live' ELSE 'rolling' END AS state,
        CASE WHEN o.keep = 'reuse' THEN f.no END AS reuse_from
      FROM rulesets r LEFT JOIN rollouts o ON o.ruleset_id = r.id AND o.status = 'scoring' LEFT JOIN rulesets f ON f.id = o.from_ruleset
      WHERE r.status = 'live' OR o.ruleset_id IS NOT NULL`).all<CatalogRuleset>()
    const carried = await this.carriedHere(resonator)
    for (const ruleset of results) {
      // a carried board (features/rulesets/carry.ts) installs nothing during the rollout, and go-live renames its live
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

  // the board weapons that off-board card weapons rank on, from the ruleset package's weapon catalog (hash checked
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
    const { results } = await this.env.LB.prepare(`SELECT c.ruleset_id AS id, f.no AS rs FROM rollout_carry c
        JOIN rollouts o ON o.ruleset_id = c.ruleset_id JOIN rulesets f ON f.id = o.from_ruleset
      WHERE c.resonator_id = ? AND o.status IN ('scoring', 'done')`).bind(String(resonator)).all<{ id: string; rs: number }>()
    return new Map(results.map((row) => [row.id, row.rs]))
  }

  private async cellsOf(rs: number, resonator: number): Promise<CellDef[]> {
    // whether a rollout may offer the cell's old score (reuse). 1: the same scorer code, or a new scorer whose check on
    // the scenario found every sample alike (features/rulesets/checks.ts checkVerdict); 2, by program: every sample
    // with an unchanged program alike; 0: scored again
    const { results } = await this.env.LB.prepare(`SELECT s.cell, substr(s.id, length(s.ruleset_id) + 2) AS key, s.team_id, s.team_key,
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
    const outcome = store.scoring.recordScores(results, Date.now(), rescore)
    if (rescore.length) await this.sendGroups(store)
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
      await this.send(store.walker.rescoreSlice(rs, ROLLOUT_SLICE, Date.now()))
      await this.wake()
      return count
    }
    const orders: JobOrder[] = []
    for (const local of which === 'errors' ? store.jobs.erroredBuilds(rs, ROLLOUT_SLICE) : which) {
      const order = store.jobs.restartJob(rs, local, lane, Date.now())
      if (order) orders.push(order)
    }
    await this.send(orders)
    await this.wake()
    return orders.length
  }

  // test data

  // a chunk of a seed batch's builds (features/devdata/seed.ts): written builds are added with their scores, and the
  // rest go to the scorer on the bulk lane as a paced walk (store.walkSlice 'fill')
  async seed(resonator: number, input: SeedInput): Promise<SeedPlaced> {
    await this.syncCatalog(resonator, { force: true })
    const store = this.board(resonator)
    const placed = store.seeds.seed(input)
    await this.send(placed.orders)
    // run the first slice of the fill walk for unscored builds
    await this.walk(store)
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

  // a build's card and stored snapshot in any state, for staff to inspect and edit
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

  // loads a copy of another deployment's board, one part at a time (features/devdata/transfer.ts); the final part opens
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

  // a re-read placed its card as another build: remove the earlier build unless another card belongs to it
  async retireCardBuild(resonator: number, local: number, card: string): Promise<boolean> {
    const store = this.board(resonator)
    if (store.build(local)?.card !== card) return false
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

  async cardBuild(resonator: number, card: string) {
    const store = this.board(resonator)
    const [build] = store.buildsOfCard(card)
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

  // a check's draw (features/rulesets/checks.ts, store.sampleScores): ok scores of the ruleset per named scenario,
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
      resonator, ver: store.ver, live: store.liveRs,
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

  // scoring messages

  private async send(orders: JobOrder[]): Promise<void> {
    if (!orders.length || !this.store) return
    const store = this.store
    // bulk work without a reuse offer is staged and sent as groups; reuse offers and new builds' jobs are sent
    // immediately, one message per job
    const staged = orders.filter((order) => order.lane === 'bulk' && !order.reuse)
    const direct = orders.filter((order) => !(order.lane === 'bulk' && !order.reuse))
    for (const lane of ['interactive', 'bulk'] as const) {
      const messages: ScoreMessage[] = []
      for (const order of direct.filter((entry) => entry.lane === lane)) {
        const build = store.build(order.local)
        if (!build) continue
        const snap = toBase64(build.snap)
        if (order.reuse && lane === 'bulk') {
          // the whole job in one message; the scorer reuses the cells it can and returns the rest to be scored in groups
          messages.push({ k: 'r', res: store.resonator, local: order.local, gen: order.gen, rs: order.rs, rid: order.rulesetId,
            from: order.reuse.from, fid: order.reuse.fromId, ...(order.reuse.detailId !== order.reuse.fromId ? { did: order.reuse.detailId } : {}),
            lane: 'bulk', snap, cells: order.cells,
            old: order.reuse.old.map((cell) => ({ ...cell, stats: cell.stats ? toBase64(cell.stats) : null })) } satisfies ReuseMessage)
          continue
        }
        // send a new build's interactive cells as one job message, scored in parallel on the scoring pool (scorer/jobs.ts
        // scoreJob, scorer/pool.ts); cells off its ranked weapons are scored lean
        const off = store.jobs.offWeaponCells(order.rs, build.snap)
        messages.push({ k: 'j', res: store.resonator, local: order.local, gen: order.gen, rs: order.rs, rid: order.rulesetId, snap,
          cells: order.cells.map((cell) => ({ cell: cell.cell, key: cell.key, ...(off.has(cell.cell) ? { lean: 1 as const } : {}) })),
          ...(order.rs === (store.liveRs ?? order.rs) ? { cs: 1 as const } : {}) } satisfies JobMessage)
      }
      await sendAll(lane === 'bulk' ? this.env.SCORE_BULK_QUEUE ?? this.env.SCORE_QUEUE : this.env.SCORE_QUEUE, messages)
    }
    store.jobs.markSent(direct, Date.now())
    if (staged.length) {
      store.groups.stage(staged, Date.now())
      await this.sendGroups(store)
    }
  }

  // the wait of staged cells for more builds of their program (GROUP_WAIT_MS, else the store's default)
  private groupWait(): number {
    const value = Number(this.env.GROUP_WAIT_MS)
    return this.env.GROUP_WAIT_MS != null && Number.isFinite(value) && value >= 0 ? value : GROUP_WAIT_MS
  }

  // send staged bulk cells as group messages: full groups at once, partial ones after a wait (store.cutGroups)
  private async sendGroups(store: BoardStore, flush = false): Promise<void> {
    const queue = this.env.SCORE_BULK_QUEUE ?? this.env.SCORE_QUEUE
    for (;;) {
      const groups = store.groups.cutGroups(Date.now(), this.groupWait(), flush)
      if (!groups.length) return
      const messages: GroupMessage[] = groups.map((group) => ({ k: 'g', res: store.resonator, rs: group.rs, rid: group.rulesetId,
        cell: group.cell, key: group.key, lane: 'bulk',
        builds: group.builds.flatMap((entry) => {
          const build = store.build(entry.local)
          return build ? [{ local: entry.local, gen: entry.gen, snap: toBase64(build.snap), ...(entry.cs ? { cs: 1 as const } : {}) }] : []
        }) }))
      await sendAll(queue, messages.filter((message) => message.builds.length))
    }
  }

  // alarm

  // schedules the alarm soon when work is pending
  private async wake(): Promise<void> {
    const store = this.store
    if (!store) return
    const now = Date.now()
    const pending = store.standings.outbox(1).length > 0 || store.details.pendingDetail(1).length > 0 || store.walker.hasRolloutWork() || store.details.detailPurges().length > 0
      || this.fills.waiting
    // heavy work waits for this isolate's next turn (pace.ts), and a stale board's entries for its seed's quiet window
    const background = BACKGROUND.some((task) => task.wants(store, now))
    const stale = store.rebuild.entriesStaleSince()
    const staged = store.groups.stagedSince()
    const at = Math.min(pending ? now + SOON_MS : Infinity,
      background ? now + Math.max(SOON_MS, heavyWait(now)) + Math.floor(Math.random() * TURN_JITTER_MS) : Infinity,
      staged != null ? Math.max(now + SOON_MS, staged + this.groupWait()) : Infinity,
      store.jobs.hasOpenJobs() ? Date.now() + WATCH_MS : Infinity, stale != null ? stale + SEED_QUIET_MS : Infinity)
    if (at === Infinity) return
    const current = await this.ctx.storage.getAlarm()
    if (current == null || current > at) await this.ctx.storage.setAlarm(at)
  }

  async alarm(): Promise<void> {
    const resonator = await this.ctx.storage.sql.exec(`SELECT v FROM meta WHERE k = 'resonator'`).toArray()[0]?.v as number | undefined
    if (resonator == null) return
    const store = this.board(resonator)
    await this.syncCatalog(resonator)
    // player-facing work runs on every alarm, each pass bounded (a slice of builds, a batch of ops or objects)
    await this.flushDetail(store)
    await this.fills.wantedSlice(store)
    await this.flushOutbox(store)
    await this.rollOut(store)
    await this.sendGroups(store)
    await this.purgeDetail(store)
    await this.sweep(store, Date.now())
    // then run the most urgent heavy step, when this isolate has a free turn
    const now = Date.now()
    const task = BACKGROUND.find((candidate) => candidate.wants(store, now))
    if (task) await heavyStep(now, () => task.step(store, now))
    await this.flushOutbox(store)
    await this.wake()
  }

  // write each finished job's staged detail as one R2 object
  private async flushDetail(store: BoardStore): Promise<void> {
    for (const pending of store.details.pendingDetail(25)) {
      const info = store.ruleset(pending.rs)
      if (!info) continue
      const staged = store.details.stagedDetail(pending.rs, pending.local)
      const buildId = formatBuildId({ resonator: store.resonator, local: pending.local })
      const object: DetailObject = { v: 1, rulesetId: info.id, buildId, gen: pending.gen, cells: {} }
      for (const [cell, body] of staged) object.cells[info.cells.get(cell)!.key] = JSON.parse(body) as CellDetail
      await this.env.LB_DATA.put(detailKey(info.id, store.resonator, buildId), await gzipJson(object),
        { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } })
      store.details.detailWritten(pending.rs, pending.local, pending.gen, Date.now())
    }
  }

  // delete an ended ruleset's detail objects on this board, a slice per alarm
  private async purgeDetail(store: BoardStore): Promise<void> {
    const [id] = store.details.detailPurges()
    if (id == null) return
    const after = store.details.detailPurgeAfter()
    const listed = await this.env.LB_DATA.list({ prefix: detailPrefix(id, store.resonator), limit: PURGE_SLICE, ...(after ? { startAfter: after } : {}) })
    // skip an object that a later ruleset's job reads (a rollout reused every cell of that build)
    const locals = listed.objects.map((object) => parseBuildId(object.key.slice(object.key.lastIndexOf('/') + 1).replace(/\.json\.gz$/, ''))?.local ?? -1)
    const readers = store.details.detailReaders(id, locals.filter((local) => local >= 0))
    const doomed = listed.objects.filter((_, index) => !readers.has(locals[index])).map((object) => object.key)
    if (doomed.length) await this.env.LB_DATA.delete(doomed)
    if (!listed.truncated) store.details.detailPurged(id)
    else if (listed.objects.length) store.details.detailPurgeProgress(listed.objects.at(-1)!.key)
  }

  private async flushOutbox(store: BoardStore): Promise<void> {
    for (let round = 0; round < 20; round += 1) {
      const ops = store.standings.outbox(OUTBOX_BATCH)
      if (!ops.length) return
      const applied = await applyOutbox(this.env.LB, String(store.resonator), ops, Date.now())
      store.standings.outboxApplied(applied)
    }
  }

  // a rolling-out ruleset walks the board a slice per alarm; its jobs are scoring once the walk has passed every build
  private async rollOut(store: BoardStore): Promise<void> {
    for (const info of store.activeRulesets()) {
      if (info.rs === store.liveRs) continue
      const { orders } = store.walker.fanOutSlice(info.rs, ROLLOUT_SLICE, Date.now())
      await this.send(orders)
    }
    await this.walk(store)
  }

  // a rescore of every build and a seed batch's unscored builds walk the board in slices, as a rollout does
  private async walk(store: BoardStore): Promise<void> {
    for (const kind of WALKS) {
      for (const rs of Object.keys(store.walker.walks(kind)).map(Number)) await this.send(store.walker.walkSlice(kind, rs, ROLLOUT_SLICE, Date.now()))
    }
  }

  // sends unsent orders and resumes stalled jobs, finishing them on their scored cells after MAX_RESUMES. local dev
  // never finishes a stalled job, because a restart drops its queue, and skips this pass while its node scorer is
  // busy
  private async sweep(store: BoardStore, now: number, stallMs = STALL_MS): Promise<{ unsent: number; resumed: number; abandoned: number }> {
    const report = { unsent: 0, resumed: 0, abandoned: 0 }
    const unsent = store.jobs.unsentOrders()
    await this.send(unsent)
    report.unsent = unsent.length
    if (this.env.LOCAL_SCORER_URL && await localScorerBusy(this.env.LOCAL_SCORER_URL)) return report
    const orders: JobOrder[] = []
    for (const job of store.jobs.stalledJobs(now - stallMs)) {
      if (job.resumes >= MAX_RESUMES && !this.env.LOCAL_SCORER_URL) {
        if (store.jobs.abandonJob(job.rs, job.local, job.gen, 'stalled', now)) report.abandoned += 1
        continue
      }
      const order = store.jobs.resumeJob(job.rs, job.local, job.gen, now)
      if (order) orders.push(order)
    }
    await this.send(orders)
    report.resumed = orders.length
    return report
  }

  // the upkeep pass on demand (maintenance, local dev's startup): `stallMs` 0 resumes every open job
  async upkeep(resonator: number, stallMs = STALL_MS, { standings = false }: { standings?: boolean } = {}) {
    const store = this.board(resonator)
    if (standings) store.standings.recheckStandings()
    await this.syncCatalog(resonator, { force: true })
    await this.flushDetail(store)
    await this.rollOut(store)
    const report = await this.sweep(store, Date.now(), stallMs)
    store.standings.resummarize()
    await this.flushOutbox(store)
    await this.wake()
    return report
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

async function localScorerBusy(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}/health`)
    if (!response.ok) return true
    const health = await response.json().catch(() => ({})) as { busy?: number; waiting?: Record<string, number> }
    const waiting = Object.values(health.waiting ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0)
    return (Number(health.busy) || 0) > 0 || waiting > 0
  } catch {
    // skip resuming jobs while the scorer is down because it would queue duplicate work
    return true
  }
}

// send messages in batches within the queue's limits: at most 100 messages and about 240 KB of bodies each
async function sendAll(queue: Queue, messages: ScoreMessage[]): Promise<void> {
  let batch: ScoreMessage[] = []
  let bytes = 0
  for (const message of messages) {
    const size = JSON.stringify(message).length + 100
    if (batch.length && (batch.length >= 100 || bytes + size > SEND_BATCH_BYTES)) {
      await queue.sendBatch(batch.map((body) => ({ body })))
      batch = []
      bytes = 0
    }
    batch.push(message)
    bytes += size
  }
  if (batch.length) await queue.sendBatch(batch.map((body) => ({ body })))
}
