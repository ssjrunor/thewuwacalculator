/*
  Author: Runor Ewhro
  description: the nearest D1 read replica, for checks on whether a read is allowed; replicas lag the primary, so
               response data is read from the primary.
*/

export const replica = (env: { LB: D1Database }): D1Database =>
  (typeof env.LB.withSession === 'function' ? env.LB.withSession('first-unconstrained') : env.LB) as unknown as D1Database
