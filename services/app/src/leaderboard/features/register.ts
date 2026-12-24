/*
  Author: Runor Ewhro
  description: registers the leaderboard's part of each platform extension point (platform/features/extensions.ts);
               the app's worker entry calls registerLeaderboard.
*/

import type { ApiEnv } from '../../env.ts'
import type { MetadataRecord } from '../../platform/clients/discord.ts'
import { HttpError } from '../../platform/http/envelope.ts'
import { uidToText } from '../../platform/shared/ids.ts'
import { setRefSql } from '../../platform/db/people.ts'
import {
  addDocumentCheck, addReadyChecks, addUnread, onAccountDeletion, onUidChange, setBuildForms, setCitedCheck, setRoleMetric,
} from '../../platform/features/extensions.ts'
import { deleteAccountRowsStatements, freshInFeed } from '../db/social.ts'
import { formsOf, isOpen, rowsOf } from './people/crossBoard.ts'
import { syncPlayerBoards } from './people/players.ts'
import { reportOr404 } from './moderation/reports.ts'
import { readyChecks } from './service/ready.ts'

// tiers by best build score, highest first, at the SOLON?! and SON?! steps of the grade ladder
// (src/domain/evaluation/grades.ts GRADE_LADDER)
export const TIERS = [
  { tier: 2, min: 150, grade: 'SOLON?!', word: 'solon' },
  { tier: 1, min: 140, grade: 'SON?!', word: 'son' },
] as const

export const tierOf = (score: number | null): number => score == null ? 0 : TIERS.find((step) => score >= step.min)?.tier ?? 0

// the role connection metadata: one integer a role requirement matches exactly
export const METADATA: MetadataRecord[] = [{ type: 3, key: 'tier', name: 'Build tier',
  description: '2: best leaderboard build is SOLON?! (score 150+). 1: best build is SON?! (140 to 149). 0: neither.' }]

// each account's tier: the best open build score across its uids. player_boards.listed is a uid's best listed build
// on each board, and the board row has its live score
async function tiersOf(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, accountIds: string[]): Promise<Map<string, number>> {
  if (!accountIds.length) return new Map()
  const { results: listed } = await env.DB.prepare(`SELECT u.account_id, b.listed FROM account_uids u JOIN player_boards b ON b.uid = u.uid
    WHERE u.account_id IN (SELECT value FROM json_each(?)) AND b.listed IS NOT NULL`).bind(JSON.stringify(accountIds))
    .all<{ account_id: string; listed: string }>()
  const rows = await rowsOf(env, listed.map((row) => row.listed))
  const best = new Map<string, number>()
  for (const { account_id: accountId, listed: buildId } of listed) {
    const row = rows.get(buildId)
    if (!isOpen(row) || row.score == null) continue
    best.set(accountId, Math.max(best.get(accountId) ?? -Infinity, row.score))
  }
  return new Map([...best].map(([accountId, score]) => [accountId, tierOf(score)]))
}

// a profile's featured builds come only from the uids linked to the account
async function checkFeatured(env: ApiEnv, accountId: string, doc: Record<string, unknown>): Promise<void> {
  const featured = Array.isArray(doc.builds) ? doc.builds as string[] : []
  if (!featured.length) return
  const [rows, { results }] = await Promise.all([rowsOf(env, featured),
    env.DB.prepare('SELECT uid FROM account_uids WHERE account_id = ?').bind(accountId).all<{ uid: string }>()])
  const uids = new Set(results.map((row) => row.uid))
  const mine = featured.every((id) => {
    const row = rows.get(id)
    return row && row.state === 'active' && uids.has(uidToText(row.uid))
  })
  if (!mine) throw new HttpError('bad_request', 'you can only feature your own builds')
}

// registers the leaderboard's part of every platform extension point, once; the api worker entry calls it before it
// mounts its routes
let registered = false
export function registerLeaderboard(): void {
  if (registered) return
  registered = true
  // a player's shown build: their best visible build on a board (player_boards.active), the latest first; and the uid of
  // build `?1`, from the projections: a player's best visible build on a board or a recent upload
  setRefSql({
    buildOf: (uid) => `(SELECT pb.active FROM player_boards pb WHERE pb.uid = ${uid} AND pb.active IS NOT NULL
    ORDER BY COALESCE(pb.listed_at, pb.updated_at) DESC LIMIT 1)`,
    uidOfBuild: `SELECT uid FROM player_boards WHERE active = ?1 UNION ALL SELECT uid FROM recent_uploads WHERE build_id = ?1 LIMIT 1`,
  })
  // sync every board when a uid becomes hidden, anonymous, banned or unbanned; D1's listed views are derived and need
  // no sync
  onUidChange(syncPlayerBoards)
  setRoleMetric({ metadata: METADATA, valuesOf: tiersOf, wordOf: (tier) => TIERS.find((step) => step.tier === tier)?.word ?? null })
  addReadyChecks(readyChecks)
  setBuildForms(formsOf)
  addDocumentCheck('featured', checkFeatured)
  // a sanction may cite a build report
  setCitedCheck(async (db, id) => { await reportOr404(db, id) })
  onAccountDeletion(deleteAccountRowsStatements)
  // before the first feed read, uploads after the account's creation count as new
  addUnread('feed', (db, account) => freshInFeed(db, account.id, account.feedSeenAt ?? account.createdAt))
}
