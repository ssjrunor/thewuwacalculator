/*
  Author: Runor Ewhro
  description: moves between the leaderboard's pages. the page in view stays until the next one is loaded, then they
               change over: from one board to another the board itself turns (its words go out first, see .turns), and
               any other page fades over the same navigation (nav.css). the newest request wins.
*/

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { armMove, motionAllowed } from '@/shared/navigation/navMotion'
import { useNavPrgrs } from '@/shared/navigation/navProgress'
import { reduced, scroller } from '../model/listed'
import { readyFor } from '../model/ready'
import { sameView, viewOf } from '../model/view'

// the words going out (.lbs .turns.leaving)
const OUT_MS = 130
// a page that takes longer than the first says it is coming, and past the second opens as it is
const SAY_MS = 260, WAIT_MS = 4000
// scrolled further than this, the head is out of view and the whole page fades
const NEAR_PX = 260

const wait = (ms: number) => new Promise((done) => { window.setTimeout(done, ms) })

export interface GoHow {
  // leaves no step back to this page
  replace?: boolean
  // the side the next board comes from: 1 the right, -1 the left
  by?: number
}

export function useGo(): { go: (path: string, how?: GoHow) => void; leaving: boolean } {
  const navigate = useNavigate()
  const { pathname, key } = useLocation()
  const asked = useRef(0)
  // the visit whose words are going out, and since when
  const [from, setFrom] = useState<string | null>(null)
  const out = useRef<{ key: string; at: number } | null>(null)

  // a page change from anywhere, or leaving the leaderboard, drops the one being waited for
  useEffect(() => () => { asked.current++; useNavPrgrs.getState().end() }, [key])

  // go stays one function for the page's life (every link and row references it), reading where the page is now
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
    const say = window.setTimeout(() => { if (id === asked.current) progress.begin(target) }, SAY_MS)
    void (async () => {
      await Promise.race([readyFor(to), wait(WAIT_MS)])
      window.clearTimeout(say)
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
