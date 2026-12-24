/*
  Author: Runor Ewhro
  description: staff tools for a build: hide, restore, rescore, verify or unverify it, and fill in what scoring maxes
               (the player name, resonator, weapon and skill levels), which changes neither scores nor ownership.
*/

import type { StaffBuildDetails, StaffUnverifiedResponse } from '@lb/contract/api'
import type { BuildSnapshot } from '@lb/contract/snapshot'
import { HttpError, json, readJsonBody, type Unchecked } from '../../../platform/http/envelope.ts'
import { getRuleset, liveRulesetId } from '../../db/rulesets.ts'
import { buildRef, type BuildRef } from '../builds/lifecycle.ts'
import { authorize, type Staff, staffActor, staffAudit as audit } from '../../../platform/auth/staff.ts'
import type { RouteContext, Route } from '../../../platform/http/router.ts'
import { nameDrawnAt } from '../../submissions/registry.ts'
import { uidToText } from '../../../platform/shared/ids.ts'
import { packSnapshot, unpackSnapshot } from '../../shared/snapshotPack.ts'
import { renamePlayerStatement, upsertPlayerStatement } from '../../../platform/db/identity.ts'
import { ownersOf } from '../../../platform/db/accounts.ts'
import { snapshotHash } from '../read/ingest.ts'
import { syncPlayerBoards } from '../people/players.ts'
import { resonatorOfId, rowsOf } from '../people/crossBoard.ts'
import { submissionOr404 } from './submissions.ts'
import { BUILD_STATE } from '../../shared/board.ts'

// hide a build for staff; the board ranks the player's next best build, and the submission id is returned for blocking
export async function hideOnBoard(ref: BuildRef, who: Staff): Promise<string | null> {
  return (await ref.board.endBuild(ref.resonator, ref.local, 'hidden', staffActor(who)))?.card ?? null
}

export async function hideBuild(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.builds.moderate')
  const ref = buildRef(context.env, context.params.id)
  // rank the player's next best build of the resonator
  if (await hideOnBoard(ref, who) == null) throw new HttpError('not_found', "this build isn't available")
  await audit(context, who, { action: 'build.hide', subjectKind: 'build', subjectId: ref.id }).run()
  return json({ ok: true })
}

// restore a build as history, and rank it again if it is the player's best
export async function restoreBuild(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.builds.moderate')
  const ref = buildRef(context.env, context.params.id)
  if (!await ref.board.restoreBuild(ref.resonator, ref.local, staffActor(who))) throw new HttpError('not_found', 'no hidden build by that id')
  await audit(context, who, { action: 'build.restore', subjectKind: 'build', subjectId: ref.id }).run()
  return json({ ok: true })
}

const NO_BUILD = "couldn't find that build"

const NAME_MAX = 32

const MAX_LEVEL = 90

const MAX_SKILL = 10

async function buildOr404(ref: BuildRef) {
  const build = await ref.board.buildRecord(ref.resonator, ref.local)
  if (!build || build.state === BUILD_STATE.deleted) throw new HttpError('not_found', NO_BUILD)
  return build
}

// POST /admin/builds/:id/rescore: restarts the build's live job
async function rescoreBuild(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.builds.moderate')
  const ref = buildRef(context.env, context.params.id)
  const liveId = await liveRulesetId(context.env.DB)
  const live = liveId ? await getRuleset(context.env.DB, liveId) : null
  if (!live) throw new HttpError('bad_request', 'no live ruleset')
  if (!await ref.board.rescore(ref.resonator, live.no, [ref.local], 'interactive')) throw new HttpError('not_found', NO_BUILD)
  await audit(context, who, { action: 'build.rescore', subjectKind: 'build', subjectId: ref.id, data: { rulesetId: live.id } }).run()
  return json({ ok: true }, { status: 202 })
}

const UNVERIFIED_LIMIT = 200

// GET /admin/builds/unverified: builds waiting for verification, the longest wait first; the boards filter the list,
// because D1 updates a moment after them
async function listUnverified(context: RouteContext): Promise<Response> {
  await authorize(context, 'lb.builds.moderate')
  const db = context.env.DB
  const from = 'FROM unverified_builds v JOIN listed_players p ON p.uid = v.uid'
  const [counted, page] = await db.batch<{ n: number } | { build_id: string; uid: string; at: number; last_name: string | null }>([
    db.prepare(`SELECT COUNT(*) AS n ${from}`),
    db.prepare(`SELECT v.build_id, v.uid, v.at, p.last_name ${from} ORDER BY v.at LIMIT ?`).bind(UNVERIFIED_LIMIT),
  ])
  const listed = page.results as Array<{ build_id: string; uid: string; at: number; last_name: string | null }>
  const [rows, owners] = await Promise.all([rowsOf(context.env, listed.map((entry) => entry.build_id)), ownersOf(db, listed.map((entry) => entry.uid))])
  const builds = listed.flatMap((entry) => {
    const slug = owners.get(entry.uid)?.slug
    const row = rows.get(entry.build_id)
    if (!row || row.state !== 'active' || row.verified || row.ownerHidden) return []
    return [{ buildId: entry.build_id, resonatorId: resonatorOfId(entry.build_id)!, formId: row.formId, uid: entry.uid, name: entry.last_name,
      ...(slug ? { slug } : {}), score: row.score, wouldRank: row.wouldRank, total: row.total, at: entry.at }]
  })
  const body: StaffUnverifiedResponse = { total: (counted.results[0] as { n: number }).n - (listed.length - builds.length), builds }
  return json(body)
}

// POST /admin/builds/:id/verified { verified }: verifies a build read from an uploaded image, which ranks it, or
// undoes that. verifying uses the image's player name when no kuro card has one; a build with a kuro card is always
// verified
async function verifyBuild(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.builds.moderate')
  const ref = buildRef(context.env, context.params.id)
  const build = await buildOr404(ref)
  const { verified } = await readJsonBody(context.request)
  if (typeof verified !== 'boolean') throw new HttpError('bad_request', 'verified is true or false')
  if (!verified && (await submissionOr404(context, build.card)).card.source === 'kuro') {
    throw new HttpError('bad_request', 'Kuro cards stay verified')
  }
  if (verified) {
    const uid = uidToText(build.uid)
    const { card } = await submissionOr404(context, build.card)
    await upsertPlayerStatement(context.env.DB, { uid, name: unpackSnapshot(build.snap).name, nameAt: nameDrawnAt(card) }, context.now).run()
    await syncPlayerBoards(context.env, uid)
  }
  if (!await ref.board.setVerified(ref.resonator, ref.local, verified, staffActor(who))) throw new HttpError('not_found', NO_BUILD)
  await audit(context, who, { action: verified ? 'build.verify' : 'build.unverify', subjectKind: 'build', subjectId: ref.id }).run()
  return json({ ok: true, verified })
}

const level = (value: unknown, max: number, what: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new HttpError('bad_request', `${what} is a whole number from 1 to ${max}`)
  return value
}

// a copy of the snapshot with the request's fields applied
function fillIn(snapshot: BuildSnapshot, body: Unchecked<StaffBuildDetails>): { next: BuildSnapshot; fields: string[]; name: string | null } {
  const next = structuredClone(snapshot)
  const fields: string[] = []
  let name: string | null = null
  if (body.name !== undefined) {
    name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > NAME_MAX) throw new HttpError('bad_request', `a name is 1 to ${NAME_MAX} characters`)
    next.name = name
    fields.push('name')
  }
  if (body.level !== undefined) {
    next.resonator.level = level(body.level, MAX_LEVEL, 'the resonator level')
    fields.push('level')
  }
  if (body.weaponId !== undefined) {
    if (typeof body.weaponId !== 'string' || !/^\d{8}$/.test(body.weaponId)) throw new HttpError('bad_request', 'a weapon is an 8 digit id')
    next.weapon.id = body.weaponId
    fields.push('weapon')
  }
  if (body.weaponLevel !== undefined) {
    next.weapon.level = level(body.weaponLevel, MAX_LEVEL, 'the weapon level')
    fields.push('weaponLevel')
  }
  const skillLevels = typeof body.skillLevels === 'object' && body.skillLevels !== null ? body.skillLevels : {}
  for (const [key, value] of Object.entries(skillLevels)) {
    // own keys only, because `in` also matches inherited names such as toString
    if (!Object.hasOwn(next.resonator.skillLevels, key)) throw new HttpError('bad_request', `${key} is not one of this build's skills`)
    next.resonator.skillLevels[key] = level(value, MAX_SKILL, `${key}'s level`)
    fields.push(`skill:${key}`)
  }
  if (!fields.length) throw new HttpError('bad_request', 'send a name, level, weaponId, weaponLevel or skillLevels')
  return { next, fields, name }
}

// POST /admin/builds/:id/details: fills in what scoring maxes; a verified build's name also renames the player on
// every board, dated by its card, and an unverified one's does at verification
async function editBuildDetails(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'lb.builds.moderate')
  const ref = buildRef(context.env, context.params.id)
  const build = await buildOr404(ref)
  const body = await readJsonBody<StaffBuildDetails>(context.request)
  const { next, fields, name } = fillIn(unpackSnapshot(build.snap), body)
  const done = await ref.board.editSnapshot(ref.resonator, ref.local, packSnapshot(next), await snapshotHash(next), build.snapHash,
    staffActor(who), fields)
  if (!done) throw new HttpError('bad_request', 'this build changed while you were editing')
  const uid = uidToText(build.uid)
  if (name && build.verified) {
    const { card } = await submissionOr404(context, build.card)
    await renamePlayerStatement(context.env.DB, uid, name, nameDrawnAt(card)).run()
    await syncPlayerBoards(context.env, uid)
  }
  await audit(context, who, { action: 'build.edit', subjectKind: 'build', subjectId: ref.id, data: { fields } }).run()
  return json({ ok: true, fields })
}

export const routes: Route[] = [
  ['POST', '/admin/builds/:id/hide', hideBuild],
  ['POST', '/admin/builds/:id/restore', restoreBuild],
  ['GET', '/admin/builds/unverified', listUnverified],
  ['POST', '/admin/builds/:id/rescore', rescoreBuild],
  ['POST', '/admin/builds/:id/details', editBuildDetails],
  ['POST', '/admin/builds/:id/verified', verifyBuild],
]
