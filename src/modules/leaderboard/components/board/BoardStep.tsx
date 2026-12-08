/*
  Author: Runor Ewhro
  description: the previous and next board, named at the page's two edges. the left and right arrow keys do the same.
               the ends meet. a step replaces the page in history, so Back leaves the boards.
*/

import { useCallback, useEffect, useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { resName } from '../../model/format'
import { boardPath } from '../../model/listed'
import { runOf } from '../../model/boardRun'
import { useScope } from '../../state/ctx'
import { restingOn } from '../../hover/intent'

export function BoardStep({ rid, off, warm }: {
  rid: string
  // the arrow keys are bound elsewhere
  off: boolean
  // loads a board ahead of its visit
  warm: (resonatorId: string) => void
}) {
  const { boards, go } = useScope()
  const run = runOf(rid, boards), here = run.indexOf(rid), n = run.length
  const at = useCallback((by: number) => run[((here + by) % n + n) % n], [run, here, n])
  // presses made before the next board shows add up
  const asked = useRef(0)
  useEffect(() => { asked.current = 0 }, [rid])

  const step = useCallback((by: number) => {
    if (n < 2) return
    asked.current += by
    // the one after it, for a quick run of presses
    if (n > 2) warm(at(asked.current + by))
    go(boardPath(at(asked.current)), { replace: true, by: asked.current })
  }, [at, n, go, warm])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
      if (!by || off || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if ((event.target as HTMLElement).closest?.('input, textarea, select, [contenteditable], [role="menu"], [role="listbox"], [role="dialog"]')) return
      event.preventDefault()
      step(by)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, off])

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
