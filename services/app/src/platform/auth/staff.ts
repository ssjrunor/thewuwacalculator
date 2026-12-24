/*
  Author: Runor Ewhro
  description: authorizes staff routes by role permission. cloudflare access, and in local dev DEV_ADMIN_TOKEN from
               this machine, is the owner, ranked above every role; the result is the audit actor, and its rank limits
               which roles and accounts it can manage.
*/

import { can, isStaff, OWNER_RANK, type Permission, type Role, ROLES, topRank } from '@app/contract/permissions'
import { verifyAccess } from './access.ts'
import { type Actor, type AuditEntry, auditStatement } from '../db/audit.ts'
import { HttpError } from '../http/envelope.ts'
import { rolesOf } from '../db/accounts.ts'
import type { RouteContext } from '../http/router.ts'
import { optionalSession } from './sessions.ts'

export interface Staff extends Actor {
  actorKind: 'admin' | 'account'
  actorId: string
  roles: readonly Role[]
  // the top role's rank; OWNER_RANK for cloudflare access and the local dev token
  rank: number
}

// returns the staff member when their role grants `permission`, else throws a 403
export async function authorize(context: RouteContext, permission: Permission): Promise<Staff> {
  const staff = await staffWith(context, permission)
  if (!staff) throw new HttpError('forbidden', 'you may not do this')
  return staff
}

// returns the staff member when one of their roles grants `permission`, else null; used by responses with extra staff
// fields
export async function staffWith(context: RouteContext, permission: Permission): Promise<Staff | null> {
  const staff = await staffOf(context)
  return staff && can(staff.roles, permission) ? staff : null
}

// whether this staff member's top role ranks above that of an account with `roles`
export const outranks = (staff: Staff, roles: readonly Role[]): boolean => staff.rank > topRank(roles)

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

// local dev only: a request to this machine with the .dev.vars token
export const isLocalDevAdmin = (context: RouteContext): boolean => devAdmin(context)

// a request to this machine (local dev only: deployed workers have no loopback name)
export const isLoopback = (context: RouteContext): boolean => LOOPBACK.has(context.url.hostname)

function devAdmin(context: RouteContext): boolean {
  const token = context.env.DEV_ADMIN_TOKEN
  const sent = context.request.headers.get('x-lb-dev-admin')
  return !!token && token.length >= 32 && sent === token && LOOPBACK.has(context.url.hostname)
}

async function staffOf(context: RouteContext): Promise<Staff | null> {
  if (devAdmin(context)) return { actorKind: 'admin', actorId: 'local-dev', roles: ROLES, rank: OWNER_RANK }
  if (context.request.headers.has('cf-access-jwt-assertion')) {
    const who = await verifyAccess(context.request, { team: context.env.ACCESS_TEAM_DOMAIN, audience: context.env.ACCESS_AUD })
    return { actorKind: 'admin', actorId: who.email ?? who.subject, roles: ROLES, rank: OWNER_RANK }
  }
  const session = await optionalSession(context)
  // an acting curator has their own staff permissions, without the target account's
  const accountId = session?.actedBy ?? session?.accountId
  const roles = accountId ? await rolesOf(context.env.DB, accountId) : []
  return accountId && isStaff(roles) ? { actorKind: 'account', actorId: accountId, roles, rank: topRank(roles) } : null
}

// the staff member's name in the audit log and moderation records
export const staffName = (staff: Staff): string => `${staff.actorKind}:${staff.actorId}`

// an audit entry with a staff member as its actor
export const staffAudit = (context: RouteContext, who: Staff, entry: Omit<AuditEntry, 'actorKind' | 'actorId'>) =>
  auditStatement(context.env.DB, { actorKind: who.actorKind, actorId: who.actorId, ...entry }, context.now)

// the staff member's name as the actor on a board or registry event
export const staffActor = (who: Staff) => `${who.actorKind}:${who.actorId}`
