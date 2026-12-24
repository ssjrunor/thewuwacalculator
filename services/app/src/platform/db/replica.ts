/*
  Author: Runor Ewhro
  description: the nearest D1 read replica, for checks on whether a read is allowed; replicas lag the primary, so
               response data is read from the primary.
*/

export const replica = (env: { DB: D1Database }): D1Database =>
  (typeof env.DB.withSession === 'function' ? env.DB.withSession('first-unconstrained') : env.DB) as unknown as D1Database
