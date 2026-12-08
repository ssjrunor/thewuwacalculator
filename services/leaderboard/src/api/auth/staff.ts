/*
  Author: Runor Ewhro
  description: authorizes staff routes by checking the caller's roles for a
               permission. a cloudflare access token is the owner, ranked above
               every role; any other caller is a signed-in account with its
               roles. in local dev, the `lb` tool is the owner through
               DEV_ADMIN_TOKEN in .dev.vars on a request to this machine. the
               result is the actor in the audit log, and its rank bounds which
               roles and accounts it may manage.
*/

import { can, isStaff, OWNER_RANK, ROLES, topRank, type Permission, type Role } from '@lb/contract/permissions'
import { verifyAccess } from '../../lib/access.ts'
import { auditStatement, type Actor, type AuditEntry } from '../../lib/audit.ts'
import { HttpError } from '../../lib/http.ts'
import { rolesOf } from '../../db/accounts.ts'
import type { RouteContext } from '../router.ts'
import { optionalSession } from './sessions.ts'

export interface Staff extends Actor {
  actorKind: 'admin' | 'account'
  actorId: string
  roles: readonly Role[]
  // the top role's rank; OWNER_RANK for cloudflare access and the local dev token
  rank: number
}

// returns the staff member for the request when their role grants `permission`; throws a 403 otherwise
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

// whether this staff member outranks an account holding `roles`: their top role is above the account's top role
export const outranks = (staff: Staff, roles: readonly Role[]): boolean => staff.rank > topRank(roles)

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

// local dev only: a request to this machine with the .dev.vars token; deployed workers have no token
export const isLocalDevAdmin = (context: RouteContext): boolean => devAdmin(context)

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
  const roles = session?.accountId ? await rolesOf(context.env.LB, session.accountId) : []
  return session?.accountId && isStaff(roles) ? { actorKind: 'account', actorId: session.accountId, roles, rank: topRank(roles) } : null
}

// how the audit log and moderation records name a staff member
export const staffName = (staff: Staff): string => `${staff.actorKind}:${staff.actorId}`

// an audit entry in a staff member's name
export const staffAudit = (context: RouteContext, who: Staff, entry: Omit<AuditEntry, 'actorKind' | 'actorId'>) =>
  auditStatement(context.env.LB, { actorKind: who.actorKind, actorId: who.actorId, ...entry }, context.now)
