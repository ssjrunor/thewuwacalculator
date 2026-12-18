/*
  Author: Runor Ewhro
  description: account roles: an account's roles, giving or taking one, and every role with its holders. staff manage
               only roles and accounts ranked below their own.
*/

import type { RoleRequest, RoleResponse } from '@lb/contract/api'
import { isRole, ROLE_DEFS, ROLES } from '@lb/contract/permissions'
import { HttpError, json, readJsonBody } from '../../http/envelope.ts'
import { accountsOf, getAccount, grantRoleStatement, linksOf, revokeRoleStatement, roleHolders, rolesOf } from '../../db/accounts.ts'
import type { RouteContext, Route } from '../../http/router.ts'
import { authorize, outranks, staffAudit as audit, staffName } from '../../auth/staff.ts'

// the account of an account id or of one of its uids
async function accountOr404(db: D1Database, subject: string) {
  const uid = /^\d{9}$/.test(subject)
  const accountId = uid ? (await accountsOf(db, [subject])).get(subject) : subject
  const account = accountId ? await getAccount(db, accountId) : null
  if (!account) throw new HttpError('not_found', uid ? 'that uid is on no account' : 'no such account')
  return account
}

// GET /admin/accounts/:id/roles: an account's roles, highest first; the id is an account id or one of its uids
async function accountRoles(context: RouteContext): Promise<Response> {
  await authorize(context, 'roles.assign')
  const account = await accountOr404(context.env.LB, context.params.id)
  return json({ id: account.id, roles: await rolesOf(context.env.LB, account.id) })
}

// POST /admin/accounts/:id/roles { role, granted }: gives or takes one role ranked below the staff member's top role,
// on an account whose top role is also below it
async function assignRole(context: RouteContext): Promise<Response> {
  const who = await authorize(context, 'roles.assign')
  const db = context.env.LB
  const account = await accountOr404(db, context.params.id)
  const { role, granted } = await readJsonBody<Partial<RoleRequest>>(context.request)
  if (!isRole(role)) throw new HttpError('bad_request', `role is ${ROLES.join(', ')}`)
  if (typeof granted !== 'boolean') throw new HttpError('bad_request', 'granted is true or false')
  if (who.actorKind === 'account' && who.actorId === account.id) throw new HttpError('bad_request', 'you cannot change your own roles')
  if (ROLE_DEFS[role].rank >= who.rank) throw new HttpError('forbidden', `only someone ranked above ${ROLE_DEFS[role].name} can give or take it`)
  const held = await rolesOf(db, account.id)
  if (!outranks(who, held)) throw new HttpError('forbidden', 'that account is ranked at or above you')
  if (held.includes(role) === granted) return json({ id: account.id, roles: held, changed: false } satisfies RoleResponse)
  await db.batch([
    granted ? grantRoleStatement(db, account.id, role, staffName(who), context.now) : revokeRoleStatement(db, account.id, role),
    audit(context, who, { action: granted ? 'account.role_grant' : 'account.role_revoke', subjectKind: 'account', subjectId: account.id,
      data: { role } })])
  const roles = granted ? ROLES.filter((r) => r === role || held.includes(r)) : held.filter((r) => r !== role)
  return json({ id: account.id, roles, changed: true } satisfies RoleResponse)
}

// GET /admin/roles: every role, highest first, with its rank, grants and holders (earliest granted first, each with
// its linked uids and in-game names)
async function listRoles(context: RouteContext): Promise<Response> {
  await authorize(context, 'roles.assign')
  const db = context.env.LB
  return json({ roles: await Promise.all(ROLES.map(async (role) => {
    const holders = await roleHolders(db, role)
    const links = await Promise.all(holders.map((holder) => linksOf(db, holder.id)))
    return { role, ...ROLE_DEFS[role], holders: holders.map((holder, i) => ({ id: holder.id, grantedAt: holder.granted_at,
      grantedBy: holder.granted_by, uids: links[i].map((link) => ({ uid: link.uid, name: link.last_name })) })) }
  })) })
}

export const routes: Route[] = [
  ['GET', '/admin/accounts/:id/roles', accountRoles],
  ['POST', '/admin/accounts/:id/roles', assignRole],
  ['GET', '/admin/roles', listRoles],
]
