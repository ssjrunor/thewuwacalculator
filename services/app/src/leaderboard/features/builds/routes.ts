/*
  Author: Runor Ewhro
  description: owner build routes: the viewer's own profile, including hidden builds, and deleting or hiding a build.
*/

import type { BuildHiddenRequest } from '@lb/contract/api'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { requireSession } from '../../../platform/auth/sessions.ts'
import { deleteBuild, ownedBuild, setOwnerHidden, visibleBuild } from './lifecycle.ts'
import { getPlayer, sessionUids } from '../../../platform/db/identity.ts'
import { ownedOrPublicJson } from '../../../platform/http/cache.ts'
import { unpackStats } from '../../shared/statsPack.ts'
import { cellBenchmarks, cellCompare } from './benchmarks.ts'
import { boardVersion, read } from '../boards/versions.ts'
import { buildDetail, cellDetail } from './detail.ts'
import { playerProfile } from '../people/profile.ts'
import { requireLiveRuleset } from '../boards/boards.ts'

// the owner deletes a build: a session that has its uid, signed in or claimed with a fresh card
async function deleteOwnBuild(context: RouteContext): Promise<Response> {
  const { ref, uid } = await ownedBuild(context, context.params.id)
  await deleteBuild(context.env, ref, uid, context.now)
  return json({ ok: true })
}

// the owner hides one of their builds from everyone else or shows it again
async function hideOwnBuild(context: RouteContext): Promise<Response> {
  const body = await readJsonBody<BuildHiddenRequest>(context.request)
  if (typeof body.hidden !== 'boolean') throw new HttpError('bad_request', 'that visibility setting looks off')
  const { ref, uid } = await ownedBuild(context, context.params.id)
  await setOwnerHidden(ref, uid, body.hidden)
  return json({ buildId: ref.id, hidden: body.hidden })
}

// the viewer's own profile: every build of every uid in the session, hidden ones marked, with the account profile;
// the uid line shows the newest uid. not cached
async function ownProfile(context: RouteContext): Promise<Response> {
  const session = await requireSession(context)
  const db = context.env.DB
  const rulesetId = await requireLiveRuleset(db)
  const uids = (await sessionUids(db, session, context.now)).map((row) => row.uid)
  const face = uids.length ? await getPlayer(db, uids[uids.length - 1]) : null
  return json(await playerProfile(context.env, rulesetId, face, true, { accountId: session.accountId, uids }, { withHidden: true }))
}

const DETAIL_CACHE_S = 600

async function getBuildDetail(context: RouteContext): Promise<Response> {
  const { ref, view, own, shared } = await visibleBuild(context)
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => buildDetail(context.env, ref.resonator, ref.id, view, own))
}

// one cell's input and damage split for the app's cell card
async function getCellDetail(context: RouteContext): Promise<Response> {
  const { ref, view, shared } = await visibleBuild(context)
  if (!view.row.rulesetId) throw new HttpError('not_found', 'no boards yet')
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => cellDetail(context.env, ref.resonator, ref.id, view.row.rulesetId!, context.params.scenarioId, view.row.detailId))
}

// one cell's 100% and 200% benchmark builds beside the build, for the board's stat and dpr readout
// the cell's benchmark pair (`compare`: with echoes and the 0% build), for the build's own energy regen and damage
async function cellReplyOf(context: RouteContext, of: typeof cellBenchmarks | typeof cellCompare): Promise<Response> {
  const { ref, view, shared } = await visibleBuild(context)
  if (!view.row.rulesetId) throw new HttpError('not_found', 'no boards yet')
  return ownedOrPublicJson(read(context, `board:${ref.resonator}`, boardVersion(context, ref.resonator)), !shared, DETAIL_CACHE_S,
    () => of(context.env, ref.resonator, ref.id, view.row.rulesetId!, context.params.scenarioId, view.row.detailId, view.row.seq,
      view.row.stats ? unpackStats(view.row.stats).energyRegen : null,
      view.cells.find((cell) => `${view.row.rulesetId}:${cell.key}` === context.params.scenarioId)?.damage ?? null))
}

const getCellBenchmarks = (context: RouteContext) => cellReplyOf(context, cellBenchmarks)
const getCellCompare = (context: RouteContext) => cellReplyOf(context, cellCompare)

export const routes: Route[] = [
  ['GET', '/players/me/profile', ownProfile],
  ['DELETE', '/builds/:id', deleteOwnBuild],
  ['PATCH', '/builds/:id', hideOwnBuild],
  ['GET', '/builds/:id', getBuildDetail],
  ['GET', '/builds/:id/cells/:scenarioId', getCellDetail],
  ['GET', '/builds/:id/cells/:scenarioId/benchmarks', getCellBenchmarks],
  ['GET', '/builds/:id/cells/:scenarioId/compare', getCellCompare],
]
