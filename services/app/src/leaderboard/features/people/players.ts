/*
  Author: Runor Ewhro
  description: sends player changes to the boards: each board stores a copy of the fields that affect listing (server,
               hidden uid, anonymous, banned), ordered by players.ver, and ignores older copies.
*/

import type { ApiEnv } from '../../../env.ts'
import { isMasked, type PlayerRow } from '../../../platform/db/identity.ts'
import type { PlayerFacts } from '../../shared/board.ts'
import { boardOf } from '../../shared/stubs.ts'

export async function playerFacts(db: D1Database, uid: string): Promise<PlayerFacts | null> {
  const row = await db.prepare(`SELECT p.*, EXISTS (SELECT 1 FROM banned_uids b WHERE b.uid = p.uid) AS banned
    FROM players p WHERE p.uid = ?`).bind(uid).first<PlayerRow & { banned: 0 | 1 }>()
  return row ? factsOf(row, row.banned === 1) : null
}

// the fields of several players, without those D1 has no row for
export async function playersFacts(db: D1Database, uids: string[]): Promise<PlayerFacts[]> {
  const { results } = await db.prepare(`SELECT p.*, EXISTS (SELECT 1 FROM banned_uids b WHERE b.uid = p.uid) AS banned
    FROM players p WHERE p.uid IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(uids)).all<PlayerRow & { banned: 0 | 1 }>()
  return results.map((row) => factsOf(row, row.banned === 1))
}

export function factsOf(row: PlayerRow, banned: boolean): PlayerFacts {
  return {
    uid: Number(row.uid), name: row.last_name, region: row.region == null ? null : Number(row.region),
    hideUid: row.hide_uid === 1, masked: isMasked(row), unlisted: banned, ver: row.ver,
  }
}

// the resonators a player has builds on
export async function playerResonators(db: D1Database, uid: string): Promise<string[]> {
  const { results } = await db.prepare('SELECT resonator_id FROM player_boards WHERE uid = ?').bind(uid).all<{ resonator_id: string }>()
  return results.map((row) => row.resonator_id)
}

// send the player's current fields to every board they are on
export async function syncPlayerBoards(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, uid: string): Promise<void> {
  const facts = await playerFacts(env.DB, uid)
  if (!facts) return
  await Promise.all((await playerResonators(env.DB, uid)).map((resonator) => boardOf(env, resonator).syncPlayer(Number(resonator), facts)))
}
