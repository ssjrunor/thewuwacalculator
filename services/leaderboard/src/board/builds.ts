/*
  Author: Runor Ewhro
  description: a board's builds and players: placing read builds, syncing players' listing facts, and owner and staff
               changes (hide, delete, verify, fill in, restore).
*/

import { unpackSnapshot } from '../shared/snapshotPack.ts'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import type { JobOrder, PlaceInput, Placement, PlaceResult, PlayerFacts } from '../shared/board.ts'

import type { BoardStore } from './store.ts'
import { type BuildRow, flagsOf, regionKey, scoredKey, STATE } from './model.ts'

export class Builds {
  constructor(private readonly board: BoardStore) {}

  // players

  // apply D1's player row when it is newer than the stored copy, and relist their builds when it changes their listing
  syncPlayer(facts: PlayerFacts): void {
    this.board.write(() => this.upsertPlayer(facts))
  }

  private upsertPlayer(facts: PlayerFacts): void {
    const before = this.board.player(facts.uid)
    if (before && before.ver >= facts.ver) return
    const flags = flagsOf(facts)
    this.board.sql.run(`INSERT INTO players (uid, name, region, flags, ver) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (uid) DO UPDATE SET name = excluded.name, region = excluded.region, flags = excluded.flags, ver = excluded.ver`,
    facts.uid, facts.name, facts.region, flags, facts.ver)
    if (!before) return
    const moved = before.flags !== flags || regionKey(before) !== regionKey({ region: facts.region, flags })
    if (!moved) return
    for (const { id } of this.board.sql.all<{ id: number }>(`SELECT id FROM builds WHERE uid = ? AND +state = ${STATE.active}`, facts.uid)) this.board.entries.relist(id)
    this.board.scope!.uids.add(facts.uid)
  }

  // builds

  // the player's stored build with the same scoring inputs as this snapshot, or null: the card's own build first, then
  // a verified one, then the newest; a staff-hidden build does not match
  private sameBuild(uid: number, card: string, snapshot: BuildSnapshot): BuildRow | null {
    // compare the player's builds on this board one by one, because there are few
    const key = scoredKey(snapshot)
    for (const build of this.board.sql.all<BuildRow>(`SELECT * FROM builds WHERE uid = ? AND +state = ${STATE.active}
      ORDER BY card = ? DESC, verified DESC, id DESC`, uid, card)) {
      if (scoredKey(unpackSnapshot(build.snap)) === key) return build
    }
    return null
  }

  // stores a read build or matches a stored one, and returns the scoring it needs
  place(input: PlaceInput): PlaceResult {
    return this.board.write(() => {
      const { now } = input
      this.upsertPlayer(input.player)
      this.board.scope!.uids.add(input.uid)
      const actor = input.owner ? `uid:${input.uid}` : null
      const same = this.sameBuild(input.uid, input.card, unpackSnapshot(input.snap))
      if (same) {
        if (input.verified && !same.verified) {
          // a verified card replaces an unverified build's card, read and date; the build's id and scores are unchanged, and
          // the build is listed by them
          this.board.sql.run(`UPDATE builds SET card = ?, snap = ?, snap_h = ?, drawn_at = ?, verified = 1 WHERE id = ?`, input.card,
            input.snap, input.snapHash, input.drawnAt, same.id)
          this.board.event(same.id, 'build.verify', actor, { card: input.card, from: same.card }, now)
          this.board.entries.relist(same.id)
          this.board.scope!.reviews.add(same.id)
        } else if (same.card === input.card && same.snap_h !== input.snapHash) {
          // a re-read of the build's own card replaces its stored reading (what scoring maxes, and the name)
          this.board.sql.run(`UPDATE builds SET snap = ?, snap_h = ? WHERE id = ?`, input.snap, input.snapHash, same.id)
          this.board.event(same.id, 'build.reread', null, { card: input.card }, now)
        }
        this.board.sql.run(`UPDATE builds SET last_seen_at = ? WHERE id = ?`, now, same.id)
        const placement: Placement = { local: same.id, active: true, repeated: true }
        return { placement, jobs: this.board.jobs.ensureJobs(same.id, 'interactive', now) }
      }
      // every build is ranked as itself and listed once its live job scores it; an unverified build is scored and unlisted
      const local = this.nextLocal()
      this.board.sql.run(`INSERT INTO builds (id, uid, seq, state, card, snap_h, snap, drawn_at, created_at, last_seen_at, verified)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, local, input.uid, input.seq, STATE.active, input.card, input.snapHash, input.snap,
      input.drawnAt, now, now, input.verified ? 1 : 0)
      this.board.event(local, 'build.submit', actor, { card: input.card }, now)
      this.board.scope!.uploads.add(local)
      if (!input.verified) this.board.scope!.reviews.add(local)
      return { placement: { local, active: true, repeated: false }, jobs: this.board.jobs.ensureJobs(local, 'interactive', now) }
    })
  }

  private nextLocal(): number {
    const next = this.board.meta<number>('next_local') ?? 1
    this.board.setMeta('next_local', next + 1)
    return next
  }

  // owner and staff

  // the owner hides a build from everyone else or shows it again; it is ranked from its stored scores
  setOwnerHidden(local: number, uid: number, hidden: boolean, now: number): boolean {
    return this.board.write(() => {
      const build = this.board.build(local)
      if (!build || build.uid !== uid || build.state !== STATE.active) return false
      if ((build.owner_hidden_at != null) === hidden) return true
      this.board.sql.run(`UPDATE builds SET owner_hidden_at = ? WHERE id = ?`, hidden ? now : null, local)
      this.board.event(local, hidden ? 'build.hide_own' : 'build.show_own', `uid:${uid}`, null, now)
      this.board.entries.relist(local)
      if (!build.verified) this.board.scope!.reviews.add(local)
      return true
    })
  }

  // remove a build for good (the owner deleted it) or until a moderator restores it (hidden); its entries and scores
  // are deleted
  endBuild(local: number, state: 'deleted' | 'hidden', actor: string, now: number, { uid }: { uid?: number } = {}): BuildRow | null {
    return this.board.write(() => {
      const build = this.board.build(local)
      if (!build || build.state === STATE.deleted || (uid != null && build.uid !== uid)) return null
      if (state === 'hidden' && build.state === STATE.hidden) return build
      for (const rs of this.board.rulesets.keys()) {
        this.board.entries.unlist(rs, local)
        this.board.jobs.dropScores(rs, local)
        this.board.sql.run(`DELETE FROM j${rs} WHERE build = ?`, local)
      }
      this.board.sql.run(`UPDATE builds SET state = ?, ended_at = ? WHERE id = ?`, STATE[state], now, local)
      this.board.event(local, state === 'deleted' ? 'build.delete' : 'build.hide', actor, null, now)
      if (state === 'deleted') this.board.push({ op: 'build_gone', gbid: this.board.gbid(local) })
      else if (!build.verified) this.board.scope!.reviews.add(local)
      this.board.scope!.uploads.add(local)
      this.board.scope!.uids.add(build.uid)
      return build
    })
  }

  // staff verify an uploaded card's build or revoke that; the build is listed or unlisted by its stored scores
  setVerified(local: number, verified: boolean, actor: string, now: number): boolean {
    return this.board.write(() => {
      const build = this.board.build(local)
      if (!build || build.state === STATE.deleted) return false
      if ((build.verified === 1) === verified) return true
      this.board.sql.run(`UPDATE builds SET verified = ? WHERE id = ?`, verified ? 1 : 0, local)
      this.board.event(local, verified ? 'build.verify' : 'build.unverify', actor, null, now)
      this.board.entries.relist(local)
      this.board.scope!.reviews.add(local)
      return true
    })
  }

  // fills in what the reader missed (the name, and the levels and skills that scoring maxes): replaces the snapshot
  // when it matches the one staff edited, else returns false
  editSnapshot(local: number, snap: Uint8Array, snapHash: string, expect: string, actor: string, fields: string[], now: number): boolean {
    return this.board.write(() => {
      const build = this.board.build(local)
      if (!build || build.state === STATE.deleted || build.snap_h !== expect) return false
      this.board.sql.run(`UPDATE builds SET snap = ?, snap_h = ? WHERE id = ?`, snap, snapHash, local)
      this.board.event(local, 'build.edit', actor, { fields }, now)
      return true
    })
  }

  // a moderator restores a hidden build: it is scored again, then ranked
  restoreBuild(local: number, actor: string, now: number): JobOrder[] | null {
    return this.board.write(() => {
      const build = this.board.build(local)
      if (!build || build.state !== STATE.hidden) return null
      this.board.sql.run(`UPDATE builds SET state = ?, ended_at = NULL WHERE id = ?`, STATE.active, local)
      this.board.event(local, 'build.restore', actor, null, now)
      if (!build.verified) this.board.scope!.reviews.add(local)
      this.board.scope!.uids.add(build.uid)
      this.board.scope!.uploads.add(local)
      return this.board.jobs.ensureJobs(local, 'interactive', now)
    })
  }
}
