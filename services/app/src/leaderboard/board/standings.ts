/*
  Author: Runor Ewhro
  description: the board's outgoing D1 changes: players' standings, uploads, the board summary and notices, added to
               the outbox at the end of each write, the paced recheck of every standing, and the paced resend of them all.
*/

import { page } from './reads.ts'
import { type HeadRow, type OutboxOp, UPLOADS_KEPT_MS } from '../shared/board.ts'
import { toBase64 } from '../../platform/shared/codec.ts'

import type { BoardStore } from './store.ts'
import { type BuildRow, hash53, PLAYER_FLAG, shownBuild, STATE } from './model.ts'

export class Standings {
  constructor(private readonly board: BoardStore) {}

  // a player's D1 row for this board (player_boards): their verified build count, best verified build (highest live
  // score, then newest) and best listed build, read by profiles and social links
  standingOf(uid: number): Omit<Extract<OutboxOp, { op: 'player_board' }>, 'op'> {
    const live = this.board.live
    const builds = this.board.sql.all<BuildRow & { best_q: number | null; listed_sr: number | null }>(
      `SELECT b.*, ${live == null ? 'NULL AS best_q, NULL AS listed_sr' : 'j.best_q, j.listed_sr'} FROM builds b
      ${live == null ? '' : `LEFT JOIN j${live} j ON j.build = b.id`} WHERE b.uid = ? AND +b.state = ${STATE.active}`, uid)
    const order = (a: typeof builds[number], b: typeof builds[number]) =>
      (b.best_q ?? -Infinity) - (a.best_q ?? -Infinity) || b.created_at - a.created_at || b.id - a.id
    const verified = builds.filter((build) => build.verified === 1)
    const best = [...verified].sort(order)[0] ?? null
    // the player's best visible build, ranked or not, shown on their profile
    const flags = this.board.player(uid)?.flags ?? 0
    const shown = builds.filter((build) => shownBuild(build, flags)).sort(order)[0] ?? null
    const listed = builds.filter((build) => build.listed_sr != null).sort(order)[0] ?? null
    return { uid, standing: verified.length, ...(builds.length > verified.length ? { kept: builds.length } : {}), active: shown ? this.board.gbid(shown.id) : null, listed: listed ? this.board.gbid(listed.id) : null,
      listedAt: listed ? listed.created_at : null, seq: best?.seq ?? null }
  }

  // the outbox ops a write queues: each touched player's standing on this board, each touched upload, and the board's
  // top
  settle(): void {
    const scope = this.board.scope!
    for (const uid of scope.uids) {
      const op: OutboxOp = { op: 'player_board', ...this.standingOf(uid) }
      // skip a standing equal to the one last sent
      const sent = hash53(JSON.stringify(op))
      const player = this.board.player(uid)
      if (player?.sent === sent) continue
      if (player) this.board.sql.run(`UPDATE players SET sent = ? WHERE uid = ?`, sent, uid)
      this.board.push(op)
    }
    for (const local of scope.uploads) {
      const build = this.board.build(local)
      // remove a deleted build's upload with it (build_gone)
      if (!build || build.state === STATE.deleted) continue
      // the activity feed shows every verified build of a listed player that is not hidden, scored or not
      const shown = shownBuild(build, this.board.player(build.uid)?.flags ?? 0)
      // its D1 row changes only with its visibility
      if (build.upload_sent === (shown ? 1 : 0)) continue
      this.board.sql.run(`UPDATE builds SET upload_sent = ? WHERE id = ?`, shown ? 1 : 0, local)
      this.board.push({ op: 'upload', gbid: this.board.gbid(local), uid: build.uid, at: this.feedAt(build), shown })
      scope.scoring.delete(local)
    }
    // rewrites the activity row of a shown upload whose scoring started or ended, which changes the uploads version read
    // by the page's pulse (uploads_changes); a pruned row stays deleted
    for (const local of scope.scoring) {
      const build = this.board.build(local)
      if (build && build.state !== STATE.deleted && build.upload_sent === 1) this.board.push({ op: 'upload_changed', gbid: this.board.gbid(local) })
    }
    for (const local of scope.reviews) {
      const build = this.board.build(local)
      if (!build || build.state === STATE.deleted) continue
      this.board.push({ op: 'unverified', gbid: this.board.gbid(local), uid: build.uid, at: build.created_at,
        waiting: !build.verified && build.state === STATE.active && build.owner_hidden_at == null })
    }
    this.summarize()
  }

  // when a build joined the activity feed: its upload, or its latest verification for one read from an uploaded image
  private feedAt(build: BuildRow): number {
    if (!build.verified) return build.created_at
    return this.board.sql.first<{ at: number | null }>(`SELECT MAX(at) AS at FROM events WHERE build = ? AND kind = 'build.verify'`,
      build.id)?.at ?? build.created_at
  }

  // the board's summary for D1 (total, the builds tied at #1, the first row), queued when it changed
  private summarize(): void {
    if (this.board.live == null) return
    const live = this.board.rulesets.get(this.board.live)!
    const total = this.board.rank(this.board.live).total(0)
    const rows = this.board.sql.all<{ build: number; ns: number }>(`SELECT build, ns FROM e${this.board.live} WHERE facet = 0 ORDER BY ns, build LIMIT 8`)
    const topQ = rows.length ? -rows[0].ns : null
    const top = rows.filter((row) => row.ns === rows[0].ns).map((row) => this.board.gbid(row.build))
    // include the first row so the boards index reads D1 alone; changes to the row (a rename, a hidden uid) count
    const first = page(this.board, { rs: this.board.live, offset: 0, limit: 1 })?.rows[0] ?? null
    const head: HeadRow | null = first ? { ...first, stats: first.stats ? toBase64(first.stats) : null } : null
    const summary = JSON.stringify([live.id, total, top, topQ, head])
    if (summary !== this.board.meta<string>('summary')) {
      this.board.setMeta('summary', summary)
      this.board.push({ op: 'board', rulesetId: live.id, total, top, topQ, head, at: Date.now() })
    }
  }

  // check the summary outside a write (upkeep) and send a changed one, such as after its shape grows, without a version
  // bump
  resummarize(): void {
    if (this.board.scope) return
    this.board.sql.transaction(() => this.summarize())
  }

  // the ops not yet applied to D1, oldest first
  outbox(limit = 500): Array<{ seq: number; op: OutboxOp }> {
    return this.board.sql.all<{ seq: number; op: string }>(`SELECT seq, op FROM outbox ORDER BY seq LIMIT ?`, limit)
      .map((row) => ({ seq: row.seq, op: JSON.parse(row.op) as OutboxOp }))
  }

  // removes every op up to `seq`, which D1 has applied
  outboxApplied(seq: number): void {
    this.board.atomic(() => this.board.sql.run(`DELETE FROM outbox WHERE seq <= ?`, seq))
  }

  // whether a recheck of every player's standing is in progress (standingsSlice)
  standingsPending(): boolean {
    return this.board.meta<number>('standings_from') != null
  }

  // rechecks a slice of players (by uid) and sends changed standings to D1, with the live ruleset selecting each
  // player's best build; returns whether players remain
  standingsSlice(limit: number): boolean {
    const from = this.board.meta<number>('standings_from')
    if (from == null) return false
    return this.board.write(() => {
      // walk builds_player (uid first); `+state` excludes builds_state from the plan, because that index reads every row
      const uids = this.board.sql.all<{ uid: number }>(`SELECT DISTINCT uid FROM builds WHERE uid > ? AND +state = ${STATE.active} ORDER BY uid LIMIT ?`, from, limit)
      for (const { uid } of uids) this.board.scope!.uids.add(uid)
      this.board.setMeta('standings_from', uids.length === limit ? uids.at(-1)!.uid : null)
      return uids.length === limit
    })
  }

  // resend, after D1 or the board was restored to an earlier time

  resending(): boolean {
    return this.board.meta<number>('resend_from') != null
  }

  // starts sending D1 every row it stores from this board, whether or not it changed since it was last sent
  startResend(): void {
    this.board.atomic(() => {
      this.board.setMeta('resend_from', 0)
      // the summary has no version to compare, so the next settle() sends it
      this.board.setMeta('summary', null)
    })
  }

  // sends a slice of builds (by local id) with their players; returns whether builds remain
  resendSlice(limit: number, now: number): boolean {
    const from = this.board.meta<number>('resend_from')
    if (from == null) return false
    return this.board.write(() => {
      const scope = this.board.scope!
      const builds = this.board.sql.all<BuildRow>(`SELECT * FROM builds WHERE id > ? ORDER BY id LIMIT ?`, from, limit)
      for (const build of builds) {
        if (!scope.uids.has(build.uid)) {
          scope.uids.add(build.uid)
          this.board.sql.run(`UPDATE players SET sent = NULL WHERE uid = ?`, build.uid)
          const player = this.board.player(build.uid)
          // before the player's standing, whose D1 triggers count on the players row
          if (player) this.board.push({ op: 'player', uid: player.uid, name: player.name, hideUid: (player.flags & PLAYER_FLAG.hideUid) !== 0,
            masked: (player.flags & PLAYER_FLAG.masked) !== 0, ver: player.ver, at: build.created_at })
        }
        if (build.state === STATE.deleted) {
          this.board.push({ op: 'build_gone', gbid: this.board.gbid(build.id) })
          continue
        }
        scope.reviews.add(build.id)
        // D1 prunes older uploads (leaderboard/features/upkeep/maintain.ts)
        if (this.feedAt(build) < now - UPLOADS_KEPT_MS) continue
        this.board.sql.run(`UPDATE builds SET upload_sent = NULL WHERE id = ?`, build.id)
        scope.uploads.add(build.id)
      }
      this.board.setMeta('resend_from', builds.length === limit ? builds.at(-1)!.id : null)
      return builds.length === limit
    })
  }

  // a restored board: new builds start at `next`, the first id never used, so an id that was public stays its build's;
  // returns the uids whose current settings the board needs from D1
  restored(next: number): number[] {
    this.board.atomic(() => this.board.setMeta('next_local', Math.max(next, this.board.meta<number>('next_local') ?? 1)))
    this.startResend()
    return this.board.sql.all<{ uid: number }>(`SELECT uid FROM players ORDER BY uid`).map((row) => row.uid)
  }
}
