/*
  Author: Runor Ewhro
  description: the app's roles and permissions, read by the server to authorize staff routes and by the app to show
               staff tools. a feature's permission names start with its prefix (the leaderboard's `lb.`); the rest are
               the app's.
*/

// an account's permissions are the union of its roles' grants, and its top role is its highest rank
// staff manage only roles and accounts ranked below their own top role

export type Permission =
  // read the report queue and take, note and close reports
  | 'lb.reports.review'
  // hide or restore any build
  | 'lb.builds.moderate'
  // submit cards without a challenge, and block cards
  | 'lb.cards.moderate'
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
  | 'lb.rulesets.manage'
  // give or take roles ranked below the staff member's top role
  | 'roles.assign'
  // uploads and documents skip the staff review queue; reports on them still reach staff
  | 'review.exempt'
  // announce, start and end maintenance and incidents, and use the service while it is closed
  | 'service.manage'
  // act as any account or uid ranked below them, with everything its owner can do (auth/acting.ts)
  | 'accounts.act'

// a role's profile look; 'angel' is the premium look (mark, light, second accent)
export type RoleLook = 'angel'

export interface RoleDef {
  name: string
  // higher ranks above lower; staff manage only roles and accounts below their own top role
  rank: number
  grants: readonly Permission[]
  look?: RoleLook
}

const EXEC: readonly Permission[] = ['lb.reports.review', 'lb.builds.moderate', 'lb.cards.moderate', 'documents.moderate', 'media.review',
  'sanctions.issue', 'history.read', 'health.read']

export const ROLE_DEFS = {
  curator: { name: 'Curator', rank: 30, grants: [...EXEC, 'lb.rulesets.manage', 'roles.assign', 'review.exempt', 'accounts.act', 'service.manage'] },
  exec: { name: 'Exec', rank: 20, grants: EXEC },
  angel: { name: 'Angel', rank: 10, grants: [], look: 'angel' },
} as const satisfies Record<string, RoleDef>

export type Role = keyof typeof ROLE_DEFS

// highest rank first
export const ROLES = (Object.keys(ROLE_DEFS) as Role[]).sort((a, b) => ROLE_DEFS[b].rank - ROLE_DEFS[a].rank)

export const isRole = (value: unknown): value is Role => typeof value === 'string' && Object.hasOwn(ROLE_DEFS, value)

// the rank of Cloudflare Access and the local dev token, above every role, so both can manage all roles
export const OWNER_RANK = Number.POSITIVE_INFINITY

// an account's top rank; 0 with no roles
export const topRank = (roles: readonly Role[]): number => roles.reduce((top, role) => Math.max(top, ROLE_DEFS[role].rank), 0)

// an account's highest role, or null with none
export const topRole = (roles: readonly Role[]): Role | null => ROLES.find((role) => roles.includes(role)) ?? null

export const can = (roles: readonly Role[], permission: Permission): boolean =>
  roles.some((role) => (ROLE_DEFS[role].grants as readonly Permission[]).includes(permission))

// staff: any role with a permission, which excludes the look-only angel role
export const isStaff = (roles: readonly Role[]): boolean => roles.some((role) => ROLE_DEFS[role].grants.length > 0)

export const hasLook = (roles: readonly Role[], look: RoleLook): boolean =>
  roles.some((role) => (ROLE_DEFS[role] as RoleDef).look === look)

// the roles with this look
export const rolesWithLook = (look: RoleLook): Role[] => ROLES.filter((role) => (ROLE_DEFS[role] as RoleDef).look === look)
