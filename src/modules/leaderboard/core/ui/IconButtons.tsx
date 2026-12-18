/*
  Author: Runor Ewhro
  description: icon buttons: an action as a lucide icon with a hover label, and a copy button that shows a check after
               copying.
*/

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Check, Pin } from 'lucide-react'

type Icon = ComponentType<{ className?: string; size?: number; strokeWidth?: number }>

export function Ib({ icon: Glyph, label, onClick, on, go, small, className, children }: {
  icon: Icon
  label: string
  onClick: () => void
  // a pressed state, e.g. pinned
  on?: boolean
  go?: boolean
  // the small size, for use inside a line of text
  small?: boolean
  // a class from the caller, e.g. for a button with a visible word
  className?: string
  children?: ReactNode
}) {
  const cls = `${small ? 'k-tool ibs' : `act ib${on ? ' on' : ''}${go ? ' go' : ''}`}${className ? ` ${className}` : ''}`
  return (
    <button type="button" className={cls} aria-label={label} aria-pressed={on} data-l={label} onClick={(event) => { event.stopPropagation(); onClick() }}>
      <Glyph className="lu" />{children}
    </button>
  )
}

export const PinIb = ({ on, what, onClick }: { on: boolean; what: string; onClick: () => void }) =>
  <Ib icon={Pin} label={on ? `Unpin ${what}` : `Pin ${what}`} on={on} onClick={onClick} />

// copies text and briefly shows a check icon
export function CopyIb({ icon: Glyph, label, text, small }: { icon: Icon; label: string; text: () => string; small?: boolean }) {
  const [done, setDone] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = () => {
    navigator.clipboard?.writeText(text()).then(() => {
      setDone(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setDone(false), 1400)
    }, () => undefined)
  }
  const cls = small ? 'k-tool ibs' : 'act ib'
  return (
    <button type="button" className={`${cls}${done ? ' done' : ''}`} aria-label={label} data-l={done ? 'Copied' : label} onClick={(event) => { event.stopPropagation(); copy() }}>
      <Glyph className="lu" /><Check className="lu ok" />
    </button>
  )
}
