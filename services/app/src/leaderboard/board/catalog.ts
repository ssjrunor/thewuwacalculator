/*
  Author: Runor Ewhro
  description: the rulesets a board scores: installing, going live, carrying tables over, cancelling and retiring
               them, and the board weapons each ranks off-board weapons on.
*/

import { canonicalJson } from '@lb/contract/canonical'
import { retiredName, rulesetTableNames, rulesetTables } from './schema.ts'
import { RankIndex } from './rank.ts'
import type { CellDef, RulesetInstall, WeaponMatch } from '../shared/board.ts'
import type { BoardStore } from './store.ts'
import { type CellInfo, infoOf, JOB, RULESET, type RulesetInfo, WALKS, weaponMatchKey } from './model.ts'

export class Catalog {
  constructor(private readonly board: BoardStore) {}

  // install a ruleset on the board: its tables and cells, numbered into facets; an installed ruleset is left unchanged
  installRuleset(def: RulesetInstall, now: number, { live = false }: { live?: boolean } = {}): RulesetInfo {
    return this.board.write(() => {
      const found = this.board.rulesets.get(def.rs)
      if (found) return found
      if (this.board.sql.first(`SELECT 1 FROM rulesets WHERE rs = ? OR id = ?`, def.rs, def.id)) {
        throw new Error(`board: ruleset ${def.id} (${def.rs}) was here before and ended; it does not come back`)
      }
      for (const statement of rulesetTables(def.rs)) this.board.sql.run(statement)
      const cells = numberFacets(def.cells)
      for (const cell of cells) {
        this.board.sql.run(`INSERT INTO cells (rs, cell, key, team_id, team_key, team_rank, weapon_id, weapon_rank, weapon_role, members,
          team_facet, weapon_facet, cell_facet, reuse) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, def.rs, cell.cell, cell.key, cell.teamId,
        cell.teamKey, cell.teamRank, cell.weaponId, cell.weaponRank, cell.weaponRole, JSON.stringify(cell.members), cell.teamFacet,
        cell.weaponFacet, cell.cellFacet, cell.reuse === false ? 0 : cell.reuse === 'program' ? 2 : 1)
      }
      const state = live && this.board.live == null ? RULESET.live : RULESET.rolling
      const reuseFrom = state === RULESET.rolling ? def.reuseFrom ?? null : null
      this.board.sql.run(`INSERT INTO rulesets (rs, id, state, installed_at, live_at, reuse_from) VALUES (?, ?, ?, ?, ?, ?)`, def.rs, def.id, state, now,
        state === RULESET.live ? now : null, reuseFrom)
      const info = infoOf(def.rs, def.id, state, reuseFrom, cells, def.weaponMatch ?? null)
      if (def.weaponMatch) this.board.setMeta(weaponMatchKey(def.rs), JSON.stringify(def.weaponMatch))
      this.board.rulesets.set(def.rs, info)
      this.board.ranks.set(def.rs, new RankIndex(this.board.sql, def.rs))
      if (state === RULESET.live) this.board.live = def.rs
      // write a rollout's entries for every build at once when its walk is done (endDeferrals)
      else this.board.setMeta('entries_deferred', JSON.stringify([...this.board.rebuild.deferredRulesets(), def.rs]))
      return info
    })
  }

  // makes a rolling ruleset live and drops the old ruleset's tables; any entries not yet written are written by the
  // bounded rebuild across alarms
  goLive(rs: number, now: number): void {
    this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      if (!info) throw new Error(`board: ruleset ${rs} is not on this board`)
      if (info.state === RULESET.live) return
      if (this.board.rebuild.isDeferred(rs)) this.board.rebuild.endDeferral([rs])
      const old = this.board.live
      this.board.sql.run(`UPDATE rulesets SET state = ?, live_at = ? WHERE rs = ?`, RULESET.live, now, rs)
      info.state = RULESET.live
      this.board.live = rs
      if (old != null) this.retire(old, RULESET.archived, now)
      // recheck every player's standing on the live ruleset, a slice of players per alarm (standingsSlice), and send the
      // changed ones
      this.board.setMeta('standings_from', 0)
    })
  }

  // whether the live ruleset's tables can be carried to a ruleset with these cells: the same cells in the same facets
  // (leaderboard/features/rulesets/carry.ts compares their scores)
  carries(cells: CellDef[]): boolean {
    const info = this.board.live == null ? undefined : this.board.rulesets.get(this.board.live)
    if (!info) return false
    const next = numberFacets(cells)
    return next.length === info.cells.size && next.every((cell) => {
      const was = info.cells.get(cell.cell)
      return !!was && was.key === cell.key && was.teamId === cell.teamId && was.teamKey === cell.teamKey && was.teamRank === cell.teamRank
        && was.weaponId === cell.weaponId && was.weaponRank === cell.weaponRank && was.weaponRole === cell.weaponRole
        && JSON.stringify(was.members) === JSON.stringify(cell.members)
        && was.teamFacet === cell.teamFacet && was.weaponFacet === cell.weaponFacet && was.cellFacet === cell.cellFacet
    })
  }

  // whether a carry can run: no entries rebuild is pending or in progress, because its state names its rulesets
  carryReady(): boolean {
    return !this.board.rebuild.entriesStale() && this.board.rebuild.rebuildJob() == null && !this.board.rebuild.unlistedRulesets().length
  }

  // makes a ruleset live by renaming the live ruleset's tables to it, for a carried board. job rows get detail_from,
  // the old ruleset whose detail objects they read; indexes are created under the new number, cells and timings move
  // with it, and the old ruleset is archived until the new one ends
  carryLive(def: RulesetInstall, now: number): RulesetInfo {
    return this.board.write(() => {
      const from = this.board.live
      if (from == null || this.board.rulesets.has(def.rs) || !this.carries(def.cells) || !this.carryReady()) {
        throw new Error(`board: ruleset ${def.id} cannot be carried from the live ruleset here`)
      }
      if (this.board.sql.first(`SELECT 1 FROM rulesets WHERE rs = ? OR id = ?`, def.rs, def.id)) {
        throw new Error(`board: ruleset ${def.id} (${def.rs}) was here before and ended; it does not come back`)
      }
      const named = rulesetTableNames
      const tables = named(from)
      const renamed = named(def.rs)
      const held = new Set(this.board.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((row) => row.name))
      // drop the indexes named for the old number; rulesetTables creates the new ones
      for (const index of this.board.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL
        AND tbl_name IN (SELECT value FROM json_each(?))`, JSON.stringify(tables))) this.board.sql.run(`DROP INDEX ${index.name}`)
      tables.forEach((table, index) => { if (held.has(table)) this.board.sql.run(`ALTER TABLE ${table} RENAME TO ${renamed[index]}`) })
      for (const statement of rulesetTables(def.rs)) this.board.sql.run(statement)
      this.board.sql.run(`UPDATE j${def.rs} SET detail_from = ? WHERE detail_from IS NULL AND detail_at IS NOT NULL`, from)
      this.board.sql.run(`UPDATE cells SET rs = ? WHERE rs = ?`, def.rs, from)
      this.board.sql.run(`UPDATE timings SET rs = ? WHERE rs = ?`, def.rs, from)
      this.board.sql.run(`UPDATE rulesets SET state = ?, ended_at = ? WHERE rs = ?`, RULESET.archived, now, from)
      this.board.sql.run(`INSERT INTO rulesets (rs, id, state, installed_at, live_at, reuse_from) VALUES (?, ?, ?, ?, ?, NULL)`,
        def.rs, def.id, RULESET.live, now, now)
      // move bands pending a rebuild to the new number
      this.board.entries.setErPending(this.board.entries.erPending().map((rs) => rs === from ? def.rs : rs))
      // walks in progress continue under the new number
      for (const kind of WALKS) {
        const walks = JSON.parse(this.board.meta<string>(`${kind}_walk`) ?? '{}') as Record<number, number>
        if (walks[from] == null) continue
        walks[def.rs] = walks[from]
        delete walks[from]
        this.board.setMeta(`${kind}_walk`, JSON.stringify(walks))
      }
      const old = this.board.rulesets.get(from)!
      const cells = [...old.cells.values()]
      // rank the builds again because the new ruleset's catalog may match weapons differently (rankSlice)
      const match = def.weaponMatch ?? old.weaponMatch
      const info = infoOf(def.rs, def.id, RULESET.live, null, cells, match)
      this.board.setMeta(weaponMatchKey(from), null)
      if (match) this.board.setMeta(weaponMatchKey(def.rs), JSON.stringify(match))
      const ranking = this.board.entries.rankWalks()
      if (ranking[from] != null) { ranking[def.rs] = ranking[from]; delete ranking[from] }
      if (!sameMatch(match, old.weaponMatch)) ranking[def.rs] = 0
      this.board.setMeta('rank_walk', Object.keys(ranking).length ? JSON.stringify(ranking) : null)
      this.board.rulesets.delete(from)
      this.board.ranks.delete(from)
      this.board.rulesets.set(def.rs, info)
      this.board.ranks.set(def.rs, new RankIndex(this.board.sql, def.rs))
      this.board.live = def.rs
      return info
    })
  }

  // drops the tables of a cancelled rolling ruleset
  cancelRuleset(rs: number, now: number): void {
    this.board.write(() => {
      const info = this.board.rulesets.get(rs)
      if (!info || info.state !== RULESET.rolling) return
      this.retire(rs, RULESET.cancelled, now)
    })
  }

  private retire(rs: number, state: number, now: number): void {
    // recheck the earlier rulesets whose objects its jobs read, which may have no readers left
    const origins = this.board.sql.all<{ rs: number }>(`SELECT DISTINCT detail_from AS rs FROM j${rs} WHERE detail_from IS NOT NULL`)
    // renaming is constant time at any size; the rows are deleted later, a measured slice per alarm (retireSlice)
    const held = new Set(this.board.sql.all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`).map((row) => row.name))
    const moved = rulesetTableNames(rs).filter((table) => held.has(table))
    for (const table of moved) this.board.sql.run(`ALTER TABLE ${table} RENAME TO ${retiredName(table)}`)
    this.setRetiring([...this.retiringTables(), ...moved.map(retiredName)])
    this.board.sql.run(`UPDATE rulesets SET state = ?, ended_at = ? WHERE rs = ?`, state, now, rs)
    // its detail objects in R2 are deleted a slice per alarm (BoardDO.purgeDetail), except those a later job reads
    this.board.details.queueDetailPurge(this.board.rulesets.get(rs)!.id)
    this.board.setMeta(weaponMatchKey(rs), null)
    const ranking = this.board.entries.rankWalks()
    if (ranking[rs] != null) {
      delete ranking[rs]
      this.board.setMeta('rank_walk', Object.keys(ranking).length ? JSON.stringify(ranking) : null)
    }
    for (const origin of origins) if (!this.board.rulesets.has(origin.rs)) this.board.details.queueDetailPurge(this.board.rulesetIdOf(origin.rs))
    this.board.rulesets.delete(rs)
    this.board.ranks.delete(rs)
    if (this.board.live === rs) this.board.live = null
  }

  // tables of ended rulesets still to empty and drop, oldest first
  retiringTables(): string[] {
    return JSON.parse(this.board.meta<string>('retiring') ?? '[]') as string[]
  }

  private setRetiring(tables: string[]): void {
    this.board.setMeta('retiring', tables.length ? JSON.stringify(tables) : null)
  }

  retiring(): boolean {
    return this.retiringTables().length > 0
  }

  // deletes up to `rows` rows of the oldest retired table, and drops it once it is empty; readers see none of it.
  // returns the rows deleted
  retireSlice(rows: number): number {
    return this.board.atomic(() => {
      const [table, ...rest] = this.retiringTables()
      if (table == null) return 0
      const found = this.board.sql.first<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, table)
      if (!found) {
        this.setRetiring(rest)
        return 0
      }
      const keys = /WITHOUT ROWID/i.test(found.sql)
        ? this.board.sql.all<{ name: string }>(`SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`, table).map((row) => row.name).join(', ')
        : 'rowid'
      const before = this.board.sql.first<{ n: number }>(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${table} LIMIT ?)`, rows)!.n
      if (before) this.board.sql.run(`DELETE FROM ${table} WHERE (${keys}) IN (SELECT ${keys} FROM ${table} LIMIT ?)`, rows)
      if (!this.board.sql.first(`SELECT 1 FROM ${table} LIMIT 1`)) {
        this.board.sql.run(`DROP TABLE ${table}`)
        this.setRetiring(rest)
      }
      return before
    })
  }

  // stores which board weapons off-board build weapons rank on (weaponMatch.ts), from the ruleset's catalog; a changed
  // match ranks the ruleset's scored builds again (rankSlice)
  setWeaponMatch(rs: number, match: WeaponMatch): void {
    const info = this.board.rulesets.get(rs)
    if (!info || (info.weaponMatch && sameMatch(info.weaponMatch, match))) return
    this.board.write(() => {
      this.board.setMeta(weaponMatchKey(rs), JSON.stringify(match))
      info.weaponMatch = match
      if (this.board.sql.first(`SELECT 1 FROM j${rs} WHERE status = ${JOB.scored} LIMIT 1`)) {
        this.board.setMeta('rank_walk', JSON.stringify({ ...this.board.entries.rankWalks(), [rs]: 0 }))
      }
    })
  }
}

const sameMatch = (a: WeaponMatch | null, b: WeaponMatch | null) => canonicalJson(a) === canonicalJson(b)

// number a ruleset's cells into facets: 0 is the whole board, then each team, each weapon, each cell
function numberFacets(cells: CellDef[]): CellInfo[] {
  const teams = [...new Map([...cells].sort((a, b) => a.teamRank - b.teamRank || a.teamKey.localeCompare(b.teamKey))
    .map((cell) => [cell.teamKey, 0])).keys()]
  const weapons = [...new Set(cells.map((cell) => cell.weaponId))].sort((a, b) => a - b)
  const teamFacet = new Map(teams.map((team, index) => [team, 1 + index]))
  const weaponFacet = new Map(weapons.map((weapon, index) => [weapon, 1 + teams.length + index]))
  const base = 1 + teams.length + weapons.length
  const seen = new Set<number>()
  return [...cells].sort((a, b) => a.cell - b.cell).map((cell) => {
    if (seen.has(cell.cell)) throw new Error(`board: cell ${cell.cell} twice`)
    seen.add(cell.cell)
    return { ...cell, teamFacet: teamFacet.get(cell.teamKey)!, weaponFacet: weaponFacet.get(cell.weaponId)!, cellFacet: base + cell.cell }
  })
}
