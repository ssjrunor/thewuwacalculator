/*
  Author: Runor Ewhro
  description: navigates between the leaderboard's pages after the next one has loaded, showing the current page until
               then; the newest request wins. a board step animates the board itself, and other navigations use
               nav.css.
*/

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { armMove, motionAllowed } from '@/shared/navigation/navMotion'
import { useNavPrgrs } from '@/shared/navigation/navProgress'
import { reduced, scroller } from '../core/dom'
import { readyFor } from './ready'
import { sameView, viewOf } from '../core/routes'
import type { GoHow } from '../core/scope'

// duration of the text's exit (.lbs .turns.leaving)
const OUT_MS = 130
// after the first delay a loading page shows its wait state, and after the second it opens without its data
const PROGRESS_DELAY_MS = 260, WAIT_MS = 4000
// past this scroll depth the head is out of view and the whole page fades
const NEAR_PX = 260

const wait = (ms: number) => new Promise((done) => { window.setTimeout(done, ms) })


export function useGo(): { go: (path: string, how?: GoHow) => void; leaving: boolean } {
  const navigate = useNavigate()
  const { pathname, key } = useLocation()
  const asked = useRef(0)
  // the visit whose text is animating out, and its start
  const [from, setFrom] = useState<string | null>(null)
  const out = useRef<{ key: string; at: number } | null>(null)

  // the pending page change, cancelled by a newer one or by leaving the leaderboard
  useEffect(() => () => { asked.current++; useNavPrgrs.getState().end() }, [key])

  // go is one stable function for the page's lifetime, because every link and row references it, and reads the current
  // location
  const at = useRef({ pathname, key })
  useLayoutEffect(() => { at.current = { pathname, key } }, [pathname, key])
  const go = useCallback((path: string, how: GoHow = {}) => {
    const { pathname, key } = at.current
    const id = ++asked.current, target = path.split(/[?#]/)[0]
    const here = viewOf(pathname), to = viewOf(target), progress = useNavPrgrs.getState()
    const options = { replace: how.replace, state: how.by ? { by: how.by } : undefined }
    if (sameView(here, to)) {
      progress.end()
      setFrom(null)
      navigate(path, options)
      scroller()?.scrollTo({ top: 0 })
      return
    }
    const turns = here.page === 'board' && to.page === 'board' && (scroller()?.scrollTop ?? 0) < NEAR_PX
    const progressTimer = window.setTimeout(() => { if (id === asked.current) progress.begin(target) }, PROGRESS_DELAY_MS)
    void (async () => {
      await Promise.race([readyFor(to), wait(WAIT_MS)])
      window.clearTimeout(progressTimer)
      if (id !== asked.current) return
      if (turns && !reduced()) {
        if (out.current?.key !== key) out.current = { key, at: performance.now() }
        setFrom(key)
        await wait(Math.max(0, out.current.at + OUT_MS - performance.now()))
        if (id !== asked.current) return
      }
      if (!turns) armMove(pathname, target)
      navigate(path, { ...options, viewTransition: !turns && motionAllowed() })
    })()
  }, [navigate])

  return { go, leaving: from === key }
}
