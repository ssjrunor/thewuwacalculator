/*
  Author: Runor Ewhro
  description: per-request state: the curator of an acting session (platform/auth/acting.ts), set by the session lookup and
               recorded in every audit entry of the request, and whether the service is in a maintenance window.
*/

import { AsyncLocalStorage } from 'node:async_hooks'

interface RequestScope {
  // the curator's account, when the request's session belongs to a curator acting as someone else
  actedBy?: string
  // set during a maintenance window (platform/http/gate.ts), when a read does not extend its session
  readOnly?: boolean
}

const scope = new AsyncLocalStorage<RequestScope>()

// runs one request's work in its own scope
export const inRequestScope = <T>(work: () => Promise<T>): Promise<T> => scope.run({}, work)

// the request's scope, or a temporary one outside a request (queues, alarms)
export const requestScope = (): RequestScope => scope.getStore() ?? {}
