/*
  Author: Runor Ewhro
  description: links and arrow keys for the previous and next board, in a loop. a step replaces the history entry, so
               Back leaves the boards.
*/

import { useCallback, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { resName } from '../core/game'
import { boardPath } from '../core/routes'
import { stepOrder } from '../viewer/boardRun'
import { useScope } from '../core/scope'
import { restingOn } from '../hover/intent'
import { useKeys } from '../core/dom'

export function BoardStep({ rid, off, warm }: {
  rid: string
  // the arrow keys are bound elsewhere
  off: boolean
  // loads a board ahead of its visit
  warm: (resonatorId: string) => void
}) {
  const { boards, go } = useScope()
  const run = stepOrder(rid, boards), here = run.indexOf(rid), n = run.length
  const at = useCallback((by: number) => run[((here + by) % n + n) % n], [run, here, n])
  // add up presses made before the next board shows
  const asked = useRef(0)
  useEffect(() => { asked.current = 0 }, [rid])

  const step = useCallback((by: number) => {
    if (n < 2) return
    asked.current += by
    // prefetch the following board for repeated presses
    if (n > 2) warm(at(asked.current + by))
    go(boardPath(at(asked.current)), { replace: true, by: asked.current })
  }, [at, n, go, warm])

  // the arrow keys step, except inside a menu, a list box or a dialog, which use them themselves
  useKeys((event) => {
    const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (!by || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    step(by)
  }, { on: !off, ignore: '[role="menu"], [role="listbox"], [role="dialog"]' })

  if (n < 2) return null
  const button = (by: -1 | 1) => {
    const id = at(by), name = resName(id)
    return (
      <button type="button" className={by < 0 ? 'l' : 'r'} aria-label={`${by < 0 ? 'Previous' : 'Next'} board: ${name}`}
        {...restingOn(() => warm(id))}
        onClick={(event) => { event.stopPropagation(); step(by) }}>
        {by < 0 ? <ChevronLeft className="lu" /> : null}<b>{name}</b>{by > 0 ? <ChevronRight className="lu" /> : null}
      </button>
    )
  }
  return <nav className="bstep" aria-label="Boards">{button(-1)}{button(1)}</nav>
}
