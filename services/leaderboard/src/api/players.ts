/*
  Author: Runor Ewhro
  description: syncs player facts to the boards. D1 stores the player; each
               board stores a copy of the fields that affect how builds list
               (server, hidden uid, anonymous, banned),
               ordered by players.ver. a change is written to D1 with a ver bump
               (db/identity.ts) and sent to every board with the player's builds,
               and boards ignore copies older than their own.
*/

import type { ApiEnv } from '../env.ts'
import { isMasked, type PlayerRow } from '../db/identity.ts'
import type { PlayerFacts } from '../board/types.ts'
import { boardOf } from './stubs.ts'

export async function playerFacts(db: D1Database, uid: string): Promise<PlayerFacts | null> {
  const row = await db.prepare(`SELECT p.*, EXISTS (SELECT 1 FROM banned_uids b WHERE b.uid = p.uid) AS banned
    FROM players p WHERE p.uid = ?`).bind(uid).first<PlayerRow & { banned: 0 | 1 }>()
  return row ? factsOf(row, row.banned === 1) : null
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

// sends the player's current facts to every board they are on
export async function syncPlayerBoards(env: Pick<ApiEnv, 'LB' | 'BOARDS'>, uid: string): Promise<void> {
  const facts = await playerFacts(env.LB, uid)
  if (!facts) return
  await Promise.all((await playerResonators(env.LB, uid)).map((resonator) => boardOf(env, resonator).syncPlayer(Number(resonator), facts)))
}
