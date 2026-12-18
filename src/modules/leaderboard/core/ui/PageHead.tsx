/*
  Author: Runor Ewhro
  description: the shared parts of leaderboard page heads: the title block with its readout, and a profile's tab
               buttons.
*/

import type { ReactNode } from 'react'

// a label between two hairlines, over a title or a group of filters
export function Rule({ word }: { word: string }) {
  return <div className="k-rule"><i /><b>{word}</b><i /></div>
}

// a page's title with a readout under it; a space reserves the readout's line while it loads
export function PageTitle({ over, title, read }: { over: string; title: string; read?: ReactNode }) {
  return <div><Rule word={over} /><h1 className="pg-h1">{title}</h1><span className="k-read">{read ?? ' '}</span></div>
}

// one tab of a page's tab row: `count` shows beside the label, `bad` marks a tab that needs attention, and `children`
// adds a mark after the label
export function TabButton({ on, onClick, count, bad, title, children }: {
  on: boolean
  onClick: () => void
  count?: number
  bad?: boolean
  title?: string
  children: ReactNode
}) {
  return (
    <button role="tab" aria-selected={on} className={`${on ? 'on' : ''}${bad ? ' bad' : ''}`} onClick={onClick} title={title}>
      {children}{count != null ? <small>{count}</small> : null}
    </button>
  )
}
