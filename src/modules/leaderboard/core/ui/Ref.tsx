/*
  Author: Runor Ewhro
  description: a link by name to a resonator's board or a player's profile, with a hover preview. a click navigates in
               place without toggling the containing row.
*/

import type { MouseEvent, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { boardPath } from '../routes'
import { useScope } from '../scope'
import { pvBoard, pvPlayer } from './hoverMarks'

// a link's click handler: a plain click navigates in place and scrolls to the top, and a modified one opens a tab. it
// stops propagation to the containing row or card
export function useGoClick(): (to: string) => (event: MouseEvent<HTMLAnchorElement>) => void {
  const { go } = useScope()
  return (to) => (event) => {
    event.stopPropagation()
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    go(to)
  }
}

export function Ref({ to, className, children, pv }: { to: string; className?: string; children: ReactNode; pv?: Record<string, string> }) {
  const click = useGoClick()
  return <Link to={to} className={`ref${className ? ` ${className}` : ''}`} onClick={click(to)} {...pv}>{children}</Link>
}

// a resonator's name, linking to its board
export const BoardRef = ({ id, children }: { id: string; children: ReactNode }) => <Ref to={boardPath(id)} pv={pvBoard(id)}>{children}</Ref>

// a player's name, linking to their profile
export function PlayerRef({ who, children }: { who: { uid: string | null; buildId: string; slug?: string; name?: string | null; anonymous?: boolean }; children: ReactNode }) {
  const { playerTo } = useScope()
  // an anonymous player has no profile to open or preview
  if (who.anonymous) return <span className="ref anon">{children}</span>
  return <Ref to={playerTo(who)} pv={pvPlayer(who)}>{children}</Ref>
}
