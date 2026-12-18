/*
  Author: Runor Ewhro
  description: reads a result from the address after a redirect (?signin=, ?discord=, ?act=), reports it once and
               removes it. a handler can change the rest of the query and the page to open.
*/

import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

// the visit each result was last handled on, since the effect can run twice before the address drops it
const handled = new Map<string, string>()

export function useReturnParam(name: string, handle: (result: string, params: URLSearchParams) => string | void) {
  const location = useLocation()
  const navigate = useNavigate()
  const result = new URLSearchParams(location.search).get(name)
  useEffect(() => {
    if (!result || handled.get(name) === location.key) return
    handled.set(name, location.key)
    const params = new URLSearchParams(location.search)
    params.delete(name)
    const pathname = handle(result, params) ?? location.pathname
    navigate({ pathname, search: params.toString() }, { replace: true })
    // read the handler once per return
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, result, location.key, location.pathname, location.search, navigate])
}
