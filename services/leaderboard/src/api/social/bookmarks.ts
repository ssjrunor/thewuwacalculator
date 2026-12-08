/*
  Author: Runor Ewhro
  description: bookmarks, an account's private saved builds. a saved build stays
               reachable after its player submits a newer card (every kept build
               stays listed on their profile); hidden or deleted builds drop out
               of the list. a build's social read says whether the viewer saved
               it and follows its player.
*/

import type { BookmarkImportRequest, BookmarksResponse, BuildSocialResponse } from '@lb/contract/api'
import { HttpError, json, readJsonBody } from '../../lib/http.ts'
import { rateLimit } from '../cards/routes.ts'
import { BOOKMARK_CAP, bookmarkCount, bookmarksOf, bookmarkStatement, isBookmarked, isFollowing, listedRefs, toRef, unbookmarkStatement } from '../../db/social.ts'
import { isOpen, resonatorOfId, rowsOf } from '../crossBoard.ts'
import { uidToText } from '../../lib/ids.ts'
import type { RouteContext } from '../router.ts'
import { visibleBuild } from '../board/routes.ts'
import { optionalSession, requireAccount } from '../auth/sessions.ts'

// GET /builds/:id/social: the viewer's own state; per-viewer, so not cached
export async function buildSocial(context: RouteContext): Promise<Response> {
  const { ref, uid } = await visibleBuild(context)
  const db = context.env.LB
  const viewer = (await optionalSession(context))?.accountId ?? null
  const [following, bookmarked] = viewer
    ? await Promise.all([isFollowing(db, viewer, 'player', uid), isBookmarked(db, viewer, ref.id)])
    : [false, false]
  const body: BuildSocialResponse = { following, bookmarked }
  return json(body)
}

// GET /bookmarks
export async function listBookmarks(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  return json(await bookmarksBody(context, session.accountId))
}

async function bookmarksBody(context: RouteContext, accountId: string): Promise<BookmarksResponse> {
  const marks = await bookmarksOf(context.env.LB, accountId)
  const rows = await rowsOf(context.env, marks.map((mark) => mark.build_id))
  const refs = await listedRefs(context.env.LB, [...rows.values()].map((row) => uidToText(row.uid)))
  const body: BookmarksResponse = { builds: marks.flatMap((mark) => {
    const row = rows.get(mark.build_id)
    const ref = row && refs.get(uidToText(row.uid))
    return isOpen(row) && ref ? [{ buildId: mark.build_id, resonatorId: resonatorOfId(mark.build_id)!, formId: row.formId,
      player: toRef(ref), at: mark.created_at }] : []
  }) }
  return body
}

// POST /bookmarks/import: merges the builds this browser saved while signed out, each at the time it was saved;
// builds closed to others are skipped, and past the cap the newest are kept. returns the saved builds after the merge
export async function importBookmarks(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await rateLimit(context.env.SUBMIT_LIMIT, `bookmark-import:${session.accountId}`)
  const db = context.env.LB
  const body = await readJsonBody<BookmarkImportRequest>(context.request, 65_536)
  const asked = (Array.isArray(body.builds) ? body.builds : []).filter((b): b is { buildId: string; at: number } =>
    typeof b?.buildId === 'string' && resonatorOfId(b.buildId) != null && typeof b.at === 'number' && Number.isFinite(b.at))
  if (asked.length > BOOKMARK_CAP) throw new HttpError('bad_request', `up to ${BOOKMARK_CAP} saved builds at a time`)
  const rows = await rowsOf(context.env, asked.map((b) => b.buildId))
  const room = Math.max(0, BOOKMARK_CAP - await bookmarkCount(db, session.accountId))
  // a saved time is used as given, capped at now
  const statements = asked.filter((b) => isOpen(rows.get(b.buildId))).sort((a, b) => b.at - a.at).slice(0, room)
    .map((b) => bookmarkStatement(db, session.accountId, b.buildId, Math.min(b.at, context.now)))
  if (statements.length) await db.batch(statements)
  return json(await bookmarksBody(context, session.accountId))
}

// PUT /builds/:id/bookmark
export async function bookmarkBuild(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const { ref } = await visibleBuild(context)
  const db = context.env.LB
  if (await bookmarkCount(db, session.accountId) >= BOOKMARK_CAP) throw new HttpError('rate_limited', `your saved builds are full (${BOOKMARK_CAP})`)
  await bookmarkStatement(db, session.accountId, ref.id, context.now).run()
  return json({ bookmarked: true })
}

// DELETE /builds/:id/bookmark: works on any build, including one hidden after it was saved
export async function unbookmarkBuild(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await unbookmarkStatement(context.env.LB, session.accountId, context.params.id).run()
  return json({ bookmarked: false })
}
