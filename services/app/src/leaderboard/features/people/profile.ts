/*
  Author: Runor Ewhro
  description: a person's profile: their stored builds across all uids, newest first, with the account's profile
               and featured builds documents, and the version it is cached under.
*/

import type { PlayerBuild, PlayerProfileResponse } from '@lb/contract/api'
import type { FeaturedDoc } from '@lb/contract/documents'
import type { ProfileDoc } from '@app/contract/profile'
import type { ApiEnv } from '../../../env.ts'
import { formatBuildId } from '../../../platform/shared/ids.ts'
import { isMasked, type PlayerRow } from '../../../platform/db/identity.ts'
import { angelSql, isAngel } from '../../../platform/db/accounts.ts'
import { accountSlug, type Person } from '../../../platform/features/account/people.ts'
import { playerResonators } from './players.ts'
import { boardOf } from '../../shared/stubs.ts'
import { shownDocuments } from '../../../platform/features/documents/documents.ts'
import { buildFields, scenarioNames } from '../boards/rows.ts'

// a person's profile. `face` is the uid it was reached by (name, region and uid line; null for an account without a
// uid); the caller sets uid visibility, and the owner's view includes hidden builds, marked
export async function playerProfile(env: Pick<ApiEnv, 'DB' | 'BOARDS'>, rulesetId: string, face: PlayerRow | null, showUid: boolean,
  person: Person, { withHidden = false }: { withHidden?: boolean } = {}): Promise<PlayerProfileResponse> {
  const [boards, docs, names, angel, slug] = await Promise.all([Promise.all(person.uids.map(async (uid) => ({ uid, resonators: await playerResonators(env.DB, uid) }))),
    person.accountId ? shownDocuments(env.DB, ['profile', 'featured'], [person.accountId], withHidden) : new Map(), scenarioNames(env.DB, rulesetId),
    isAngel(env.DB, person.accountId),
    person.accountId ? accountSlug(env.DB, person.accountId, Date.now()) : null])
  const perBoard = await Promise.all(boards.flatMap(({ uid, resonators }) => resonators.map(async (resonatorId) => {
    const resonator = Number(resonatorId)
    const rows = await boardOf(env, resonator).playerBuilds(resonator, Number(uid), withHidden)
    return rows.map((row): PlayerBuild => ({
      ...buildFields(formatBuildId({ resonator, local: row.local }), resonatorId, row, names), verified: row.verified, drawnAt: row.drawnAt,
      ...(row.wouldRank != null ? { wouldRank: row.wouldRank } : {}),
      submittedAt: row.submittedAt, ...(withHidden ? { hidden: row.ownerHidden } : {}),
    }))
  })))
  return {
    rulesetId, uid: face && showUid ? face.uid : null, name: face?.last_name ?? null, region: face && showUid ? face.region : null,
    ...(face && isMasked(face) ? { anonymous: true } : {}),
    ...(face ? { firstSeenAt: face.first_seen_at } : {}),
    profile: (person.accountId ? docs.get(`profile:${person.accountId}`) as ProfileDoc | undefined : undefined) ?? null,
    featured: (person.accountId ? (docs.get(`featured:${person.accountId}`) as FeaturedDoc | undefined)?.builds : undefined) ?? [],
    ...(angel ? { angel: true } : {}),
    ...(slug ? { slug } : {}),
    builds: perBoard.flat().sort((a, b) => b.submittedAt - a.submittedAt || (a.buildId < b.buildId ? 1 : -1)),
  }
}

// the response's shape version, part of the cache key (f: featured builds read from the `featured` document)
const PROFILE_SHAPE = 'f'

// the inputs of a person's profile: their uids' rows and standings (players.boards_changes counts their writes), and
// their account's profile and links
export async function profileVersion(db: D1Database, person: Person): Promise<string> {
  const row = await db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(p.ver), 0) AS ver, COALESCE(SUM(p.boards_changes), 0) AS boards,
      (SELECT MAX(updated_at) FROM documents WHERE kind IN ('profile', 'featured') AND owner_id = ?2) AS doc,
      (SELECT MAX(linked_at) FROM account_uids WHERE account_id = ?2) AS linked,
      ${angelSql('?2')} AS angel
    FROM players p WHERE p.uid IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(person.uids), person.accountId)
    .first<{ n: number; ver: number; boards: number; doc: number | null; linked: number | null; angel: number | null }>()
  return `${PROFILE_SHAPE}.${row?.n ?? 0}.${row?.ver ?? 0}.${row?.boards ?? 0}.${row?.doc ?? 0}.${row?.linked ?? 0}.${row?.angel ?? 0}`
}
