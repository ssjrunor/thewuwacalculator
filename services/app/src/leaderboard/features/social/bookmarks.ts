/*
  Author: Runor Ewhro
  description: an account's bookmarks, its private saved builds, without hidden and deleted ones, and the viewer's
               saved and following state for a build.
*/

import type { BookmarkImportRequest, BookmarksResponse, BuildSocialResponse } from '@lb/contract/api'
import { HttpError, json, readJsonBody } from '../../../platform/http/envelope.ts'
import { BOOKMARK_CAP, bookmarkCount, bookmarksOf, bookmarkStatement, isBookmarked, isFollowing, unbookmarkStatement } from '../../db/social.ts'
import { listedRefs, toRef } from '../../../platform/db/people.ts'
import { isOpen, resonatorOfId, rowsOf } from '../people/crossBoard.ts'
import { uidToText } from '../../../platform/shared/ids.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { optionalSession, requireAccount } from '../../../platform/auth/sessions.ts'
import { rateLimit } from '../../../platform/http/rateLimit.ts'
import { visibleBuild } from '../builds/lifecycle.ts'

// GET /builds/:id/social: the viewer's own state, uncached
async function buildSocial(context: RouteContext): Promise<Response> {
  const { ref, uid } = await visibleBuild(context)
  const db = context.env.DB
  const viewer = (await optionalSession(context))?.accountId ?? null
  const [following, bookmarked] = viewer
    ? await Promise.all([isFollowing(db, viewer, 'player', uid), isBookmarked(db, viewer, ref.id)])
    : [false, false]
  const body: BuildSocialResponse = { following, bookmarked }
  return json(body)
}

// GET /bookmarks
async function listBookmarks(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  return json(await bookmarksBody(context, session.accountId))
}

async function bookmarksBody(context: RouteContext, accountId: string): Promise<BookmarksResponse> {
  const marks = await bookmarksOf(context.env.DB, accountId)
  const rows = await rowsOf(context.env, marks.map((mark) => mark.build_id))
  const refs = await listedRefs(context.env.DB, [...rows.values()].map((row) => uidToText(row.uid)))
  const body: BookmarksResponse = { builds: marks.flatMap((mark) => {
    const row = rows.get(mark.build_id)
    const ref = row && refs.get(uidToText(row.uid))
    return isOpen(row) && ref ? [{ buildId: mark.build_id, resonatorId: resonatorOfId(mark.build_id)!, formId: row.formId,
      player: toRef(ref), at: mark.created_at }] : []
  }) }
  return body
}

// POST /bookmarks/import: merges the builds saved in this browser while signed out, with their saved times, without
// builds closed to others; over the cap, the newest are stored. returns the saved builds after the merge
async function importBookmarks(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await rateLimit(context.env.SUBMIT_LIMIT, `bookmark-import:${session.accountId}`)
  const db = context.env.DB
  const body = await readJsonBody<BookmarkImportRequest>(context.request, 65_536)
  const asked = (Array.isArray(body.builds) ? body.builds : []).filter((b): b is { buildId: string; at: number } =>
    typeof b?.buildId === 'string' && resonatorOfId(b.buildId) != null && typeof b.at === 'number' && Number.isFinite(b.at))
  if (asked.length > BOOKMARK_CAP) throw new HttpError('bad_request', `up to ${BOOKMARK_CAP} saved builds at a time`)
  const rows = await rowsOf(context.env, asked.map((b) => b.buildId))
  const room = Math.max(0, BOOKMARK_CAP - await bookmarkCount(db, session.accountId))
  // a saved time, capped at the current time
  const statements = asked.filter((b) => isOpen(rows.get(b.buildId))).sort((a, b) => b.at - a.at).slice(0, room)
    .map((b) => bookmarkStatement(db, session.accountId, b.buildId, Math.min(b.at, context.now)))
  if (statements.length) await db.batch(statements)
  return json(await bookmarksBody(context, session.accountId))
}

// PUT /builds/:id/bookmark
async function bookmarkBuild(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  const { ref } = await visibleBuild(context)
  const db = context.env.DB
  if (await bookmarkCount(db, session.accountId) >= BOOKMARK_CAP) throw new HttpError('rate_limited', `your saved builds are full (${BOOKMARK_CAP})`)
  await bookmarkStatement(db, session.accountId, ref.id, context.now).run()
  return json({ bookmarked: true })
}

// DELETE /builds/:id/bookmark: removes the save of any build, including one hidden after it was saved
async function unbookmarkBuild(context: RouteContext): Promise<Response> {
  const session = await requireAccount(context)
  await unbookmarkStatement(context.env.DB, session.accountId, context.params.id).run()
  return json({ bookmarked: false })
}

export const routes: Route[] = [
  ['GET', '/bookmarks', listBookmarks],
  ['POST', '/bookmarks/import', importBookmarks],
  ['PUT', '/builds/:id/bookmark', bookmarkBuild],
  ['DELETE', '/builds/:id/bookmark', unbookmarkBuild],
  ['GET', '/builds/:id/social', buildSocial],
]
