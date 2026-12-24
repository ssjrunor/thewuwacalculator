/*
  Author: Runor Ewhro
  description: build operations in the api: resolving a public id to its board, access checks, and owner changes
               (delete, hide). the board applies ranking changes and sends the related D1 changes through its outbox.
*/

import type { ApiEnv } from '../../../env.ts'
import { auditStatement } from '../../../platform/db/audit.ts'
import { HttpError } from '../../../platform/http/envelope.ts'
import { type BuildKey, formatBuildId, parseBuildId, uidToInt, uidToText } from '../../../platform/shared/ids.ts'
import type { SessionActor } from '../../../platform/auth/cookies.ts'
import { optionalSession, requireLinkedUid, requireOwnUid } from '../../../platform/auth/sessions.ts'
import type { RouteContext } from '../../../platform/http/router.ts'
import { boardOf } from '../../shared/stubs.ts'
import type { BuildView } from '../../shared/board.ts'
import { getListedPlayer, sessionHasUid } from '../../../platform/db/identity.ts'
import { staffWith } from '../../../platform/auth/staff.ts'
import { replica } from '../../../platform/db/replica.ts'

export interface BuildRef extends BuildKey {
  id: string
  board: ReturnType<typeof boardOf>
}

// a public build id's board and local id; throws not_found for an invalid id
export function buildRef(env: Pick<ApiEnv, 'BOARDS'>, id: string): BuildRef {
  const key = parseBuildId(id)
  if (!key) throw new HttpError('not_found', "this build isn't available")
  return { ...key, id: formatBuildId(key), board: boardOf(env, key.resonator) }
}

// a build in its board's current state, or null
export async function buildViewOf(env: Pick<ApiEnv, 'BOARDS'>, id: string): Promise<{ ref: BuildRef; view: BuildView } | null> {
  const ref = buildRef(env, id)
  const view = await ref.board.build(ref.resonator, ref.local)
  return view ? { ref, view } : null
}

// a stored build of one of the session's uids, with that uid; `linked` requires the uid on the signed-in account, for
// writing a build's notes and looks
export async function ownedBuild(context: Pick<RouteContext, 'request' | 'env' | 'now'>, id: string,
  { linked = false }: { linked?: boolean } = {}): Promise<{ ref: BuildRef; view: BuildView; uid: string; session: SessionActor }> {
  const found = await buildViewOf(context.env, id)
  if (!found || found.view.row.state === 'deleted' || found.view.row.state === 'hidden') throw new HttpError('not_found', "this build isn't available")
  const uid = uidToText(found.view.row.uid)
  const session = linked ? await requireLinkedUid(context, uid) : await requireOwnUid(context, uid)
  return { ...found, uid, session }
}

// deletes an owner's build, and the board ranks their next best. only a session with its uid, or a fresh-card login,
// can submit its cards again (cards/routes.ts takeKnown); the board's outbox removes bookmarks and notifications
export async function deleteBuild(env: Pick<ApiEnv, 'DB'>, ref: BuildRef, uid: string, now: number): Promise<void> {
  const ended = await ref.board.endBuild(ref.resonator, ref.local, 'deleted', `uid:${uid}`, uidToInt(uid) ?? undefined)
  if (!ended) throw new HttpError('not_found', "this build isn't available")
  await auditStatement(env.DB, { actorKind: 'uid', actorId: uid, action: 'build.delete', subjectKind: 'build', subjectId: ref.id }, now).run()
}

// the owner hides a build from everyone else or shows it again; it is ranked from its stored scores
export async function setOwnerHidden(ref: BuildRef, uid: string, hidden: boolean): Promise<void> {
  if (!await ref.board.setOwnerHidden(ref.resonator, ref.local, uidToInt(uid)!, hidden)) throw new HttpError('forbidden', "this build can't be hidden right now")
}

// whether the request's session has this uid, claimed or linked to its account
export async function viewerOwns(context: RouteContext, uid: string): Promise<boolean> {
  const session = await optionalSession(context)
  return session ? sessionHasUid(context.env.DB, session, uid) : false
}

// returns a build visible to the viewer: a stored, verified, shown build of a listed player, or any stored build of
// the viewer's own; staff can also open unverified ones. `shared` is whether everyone can open it, which allows
// caching
export async function visibleBuild(context: RouteContext): Promise<{ ref: BuildRef; view: BuildView; own: boolean; shared: boolean; uid: string }> {
  const found = await buildViewOf(context.env, context.params.id)
  if (!found || found.view.row.state !== 'active') throw new HttpError('not_found', "this build isn't available")
  const uid = uidToText(found.view.row.uid)
  const own = await viewerOwns(context, uid)
  if (!own && (found.view.row.ownerHidden || !await getListedPlayer(replica(context.env), uid))) throw new HttpError('not_found', "this build isn't available")
  if (!own && !found.view.row.verified && !await staffWith(context, 'lb.reports.review')) throw new HttpError('not_found', "this build isn't available")
  return { ...found, own, shared: !own && found.view.row.verified, uid }
}
