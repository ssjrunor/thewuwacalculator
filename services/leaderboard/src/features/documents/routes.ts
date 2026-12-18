/*
  Author: Runor Ewhro
  description: documents written by a signed-in account: its profile, its showcase card per resonator and its saved
               board views, each sent whole and stored as parsed by the shared schema.
*/

import { type DocumentKind, documentMedia, DOCUMENTS, isDocumentKind, loadoutKey, readDocument } from '@lb/contract/documents'
import type { DocumentResponse } from '@lb/contract/api'
import { auditStatement } from '../../db/audit.ts'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { deleteDocumentStatement, type DocumentRow, documentsOf, putDocumentStatement } from '../../db/documents.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { requireAccount } from '../../auth/sessions.ts'
import { staffName, staffWith } from '../../auth/staff.ts'
import { assertNotMuted } from '../../auth/writers.ts'
import { rowsOf } from '../people/crossBoard.ts'
import { uidToText } from '../../shared/ids.ts'
import type { ApiEnv } from '../../env.ts'
import { accountSlug } from '../people/people.ts'
import { checkMedia, type Shown } from './documents.ts'

// checks that a profile features only builds of the uids linked to the account
async function checkFeatured(env: Pick<ApiEnv, 'LB' | 'BOARDS'>, accountId: string, featured: string[]): Promise<void> {
  if (!featured.length) return
  const [rows, { results }] = await Promise.all([rowsOf(env, featured),
    env.LB.prepare('SELECT uid FROM account_uids WHERE account_id = ?').bind(accountId).all<{ uid: string }>()])
  const uids = new Set(results.map((row) => row.uid))
  const mine = featured.every((id) => {
    const row = rows.get(id)
    return row && row.state === 'active' && uids.has(uidToText(row.uid))
  })
  if (!mine) throw new HttpError('bad_request', 'you can only feature your own builds')
}

function parse<K extends DocumentKind>(kind: K, body: unknown) {
  const result = DOCUMENTS[kind].schema.safeParse(body)
  if (!result.success) {
    // schema paths name the field to fix; the message omits the validator's JSON/type diagnostics
    const issue = result.error.issues[0]
    const labels: Record<string, string> = { displayName: 'display name', bio: 'signature', links: 'profile links',
      accent: 'accent colour', avatar: 'avatar', banner: 'banner', featured: 'featured builds', privacy: 'privacy settings',
      avatarFrame: 'avatar framing', bannerFrame: 'banner framing',
      views: 'saved views', style: 'card style', saved: 'card settings' }
    const field = issue?.path.includes('label') ? 'profile link label' : labels[String(issue?.path[0])] ?? `${kind} settings`
    let detail = `your ${field} looks off`
    if (issue?.path.includes('url')) detail = 'links need a full https:// address'
    else if (issue?.code === 'too_big') {
      const unit = issue.origin === 'string' ? 'characters' : issue.origin === 'array' ? 'items' : null
      detail = unit ? `your ${field} is over ${issue.maximum} ${unit}`
        : `a ${field} value is too high`
    } else if (issue?.code === 'too_small') {
      detail = issue.origin === 'string' ? `your ${field} needs at least ${issue.minimum} ${issue.minimum === 1 ? 'character' : 'characters'}`
        : `a ${field} value is too low`
    }
    throw new HttpError('bad_request', detail)
  }
  return result.data
}

const response = (row: Pick<DocumentRow, 'kind' | 'owner_id'>, body: Shown, at: number): DocumentResponse =>
  ({ kind: row.kind, ownerId: row.owner_id, body, updatedAt: at })

type Owner = (typeof DOCUMENTS)[DocumentKind]['owner']

interface Target {
  kind: DocumentKind
  ownerId: string
  uid: string | null
  accountId: string | null
}

// the owner of a document: the signed-in account (profile, saved views) or one of its card looks per resonator
// (`account:resonator`)
async function target(context: RouteContext, kind: string, from: Owner): Promise<Target> {
  if (!isDocumentKind(kind) || DOCUMENTS[kind].owner !== from) throw new HttpError('not_found', 'no such document')
  const session = await requireAccount(context)
  const who = { uid: null, accountId: session.accountId }
  if (from === 'account') return { kind, ownerId: session.accountId, ...who }
  const resonatorId = context.params.resonatorId
  if (!/^\d{4}$/.test(resonatorId)) throw new HttpError('bad_request', "who's that resonator?")
  const has = await context.env.LB.prepare(`SELECT 1 AS n FROM player_boards b JOIN account_uids l ON l.uid = b.uid
      WHERE l.account_id = ? AND b.resonator_id = ? AND b.standing > 0 LIMIT 1`).bind(session.accountId, resonatorId).first()
  if (!has) throw new HttpError('not_found', "you don't have a build for that resonator yet")
  return { kind, ownerId: loadoutKey(session.accountId, resonatorId), ...who }
}

const actorOf = (at: Target) => at.uid ? { actorKind: 'uid' as const, actorId: at.uid } : { actorKind: 'account' as const, actorId: at.accountId! }

// PUT a document: the whole body, stored as parsed
function putAt(from: Owner, fixedKind?: DocumentKind) {
  return async (context: RouteContext): Promise<Response> => {
    const at = await target(context, fixedKind ?? context.params.kind, from)
    const { kind, ownerId } = at
    const db = context.env.LB
    // muted writers cannot change public documents; saved views are private and exempt
    if (kind !== 'views') await assertNotMuted(db, at, context.now)
    const body = parse(kind, await readJsonBody<unknown>(context.request))
    await checkMedia(db, at.accountId, documentMedia(kind, body))
    if (kind === 'profile') await checkFeatured(context.env, at.accountId!, (body as { featured: string[] }).featured)
    // store a document from a writer exempt from review as reviewed, which leaves it out of the staff queue
    const exempt = await staffWith(context, 'review.exempt')
    await db.batch([putDocumentStatement(db, { kind, ownerId, version: DOCUMENTS[kind].version, body,
      reviewedBy: exempt ? staffName(exempt) : null }, context.now),
      auditStatement(db, { ...actorOf(at), action: 'document.write', subjectKind: 'document', subjectId: `${kind}:${ownerId}` }, context.now)])
    // the account's address is made from the profile's display name, so a new name changes it at once
    if (kind === 'profile') await accountSlug(db, at.accountId!, context.now)
    return json(response({ kind, owner_id: ownerId }, body, context.now))
  }
}

function deleteAt(from: Owner, fixedKind?: DocumentKind) {
  return async (context: RouteContext): Promise<Response> => {
    const at = await target(context, fixedKind ?? context.params.kind, from)
    const db = context.env.LB
    await db.batch([deleteDocumentStatement(db, at.kind, at.ownerId),
      auditStatement(db, { ...actorOf(at), action: 'document.clear', subjectKind: 'document', subjectId: `${at.kind}:${at.ownerId}` }, context.now)])
    if (at.kind === 'profile') await accountSlug(db, at.accountId!, context.now)
    return json({ ok: true })
  }
}

// PUT and DELETE /players/me/documents/:kind: the signed-in person's profile
const putPlayerDocument = putAt('account')

const deletePlayerDocument = deleteAt('account')

// PUT and DELETE /players/me/cards/:resonatorId: the showcase card for every build of that resonator across the
// person's uids
const putCardDocument = putAt('loadout', 'card')

const deleteCardDocument = deleteAt('loadout', 'card')

// PUT and DELETE /account/documents/:kind (saved board views and the profile)
const putAccountDocument = putAt('account')

const deleteAccountDocument = deleteAt('account')

// GET /account/documents/:kind: the account's document, or null
async function getAccountDocument(context: RouteContext): Promise<Response> {
  const at = await target(context, context.params.kind, 'account')
  const row = (await documentsOf(context.env.LB, [at.kind], [at.ownerId])).get(`${at.kind}:${at.ownerId}`)
  const body = row ? readDocument(row.kind, row.schema_ver, row.body) : null
  return json(row && body ? response(row, body, row.updated_at) : null)
}

export const routes: Route[] = [
  ['PUT', '/players/me/documents/:kind', putPlayerDocument],
  ['DELETE', '/players/me/documents/:kind', deletePlayerDocument],
  ['PUT', '/players/me/cards/:resonatorId', putCardDocument],
  ['DELETE', '/players/me/cards/:resonatorId', deleteCardDocument],
  ['GET', '/account/documents/:kind', getAccountDocument],
  ['PUT', '/account/documents/:kind', putAccountDocument],
  ['DELETE', '/account/documents/:kind', deleteAccountDocument],
]
