/*
  Author: Runor Ewhro
  description: leaderboard roles and permissions. an account has any number of roles; each role has a rank, grants a
               fixed set of permissions and may give its holders a look. an account's permissions are the union of its
               roles' grants, and its top role is its highest rank. staff manage only roles and accounts ranked below
               their own top role. every staff route requires one permission by name; the service enforces it, and the
               app reads the same table to choose which tools to show.
*/

export type Permission =
  // read the report queue and take, note and close reports
  | 'reports.review'
  // hide or restore any build
  | 'builds.moderate'
  // submit cards without a challenge, and block cards
  | 'cards.moderate'
  // clear a player's or build's settings documents
  | 'documents.moderate'
  // approve or reject uploaded media
  | 'media.review'
  // warn, suspend or ban a uid or an account, and lift it
  | 'sanctions.issue'
  // read any subject's full history: its audit trail, reports and sanctions
  | 'history.read'
  // read service health
  | 'health.read'
  // publish, rescore and activate rulesets
  | 'rulesets.manage'
  // give or take the roles ranked below the holder's top role
  | 'roles.assign'
  // what they upload or write goes out without waiting in a staff queue; reports on it still reach staff
  | 'review.exempt'

// how a role marks its holders' profiles; 'angel' is the premium look (mark, light, second accent)
export type RoleLook = 'angel'

export interface RoleDef {
  name: string
  // higher outranks lower; staff manage only roles and accounts ranked below their own top role
  rank: number
  grants: readonly Permission[]
  look?: RoleLook
}

const EXEC: readonly Permission[] = ['reports.review', 'builds.moderate', 'cards.moderate', 'documents.moderate', 'media.review',
  'sanctions.issue', 'history.read', 'health.read']

export const ROLE_DEFS = {
  curator: { name: 'Curator', rank: 30, grants: [...EXEC, 'rulesets.manage', 'roles.assign', 'review.exempt'] },
  exec: { name: 'Exec', rank: 20, grants: EXEC },
  angel: { name: 'Angel', rank: 10, grants: [], look: 'angel' },
} as const satisfies Record<string, RoleDef>

export type Role = keyof typeof ROLE_DEFS

// highest rank first
export const ROLES = (Object.keys(ROLE_DEFS) as Role[]).sort((a, b) => ROLE_DEFS[b].rank - ROLE_DEFS[a].rank)

export const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(ROLE_DEFS, value)

// the rank of Cloudflare Access and the local dev token: above every role, so they manage all of them
export const OWNER_RANK = Number.POSITIVE_INFINITY

// an account's top rank; 0 with no roles
export const topRank = (roles: readonly Role[]): number => roles.reduce((top, role) => Math.max(top, ROLE_DEFS[role].rank), 0)

// an account's highest role, or null with none
export const topRole = (roles: readonly Role[]): Role | null => ROLES.find((role) => roles.includes(role)) ?? null

export const can = (roles: readonly Role[], permission: Permission): boolean =>
  roles.some((role) => (ROLE_DEFS[role].grants as readonly Permission[]).includes(permission))

// staff: any role that grants a permission; a look-only role (angel) is not staff
export const isStaff = (roles: readonly Role[]): boolean => roles.some((role) => ROLE_DEFS[role].grants.length > 0)

export const hasLook = (roles: readonly Role[], look: RoleLook): boolean =>
  roles.some((role) => (ROLE_DEFS[role] as RoleDef).look === look)

// the roles that give their holders this look
export const rolesWithLook = (look: RoleLook): Role[] => ROLES.filter((role) => (ROLE_DEFS[role] as RoleDef).look === look)
