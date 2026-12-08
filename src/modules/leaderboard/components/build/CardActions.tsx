/*
  Author: Runor Ewhro
  description: the card image actions of an opened build: customize (the look editor), capture and copy.
*/

import { useEffect, useRef, useState, type ComponentType, type MutableRefObject } from 'react'
import { Check, ChevronDown, Clipboard, Image as ImageIcon, SlidersHorizontal } from 'lucide-react'
import { TbCameraDown } from 'react-icons/tb'
import { useScope } from '../../state/ctx'
import { openLooks } from '../../state/looks'
import { said } from '../../chrome/toasts'

type Action = 'capture' | 'copy'
const WORDS: Record<Action, { rest: string; busy: string; done: string; label: string }> = {
  capture: { rest: 'Capture', busy: 'Capturing', done: 'Captured', label: 'Capture card' },
  copy: { rest: 'Copy', busy: 'Copying', done: 'Copied', label: 'Copy card image' },
}

// a png of the drawn card, once the next frame has painted
async function cardPng(card: HTMLElement): Promise<Blob> {
  const { renderBuildCardPng } = await import('@/modules/simulation/surfaces/showcase/captureBuildCard.ts')
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  return renderBuildCardPng(card)
}

export function CardActions({ cardRef, ready, name, resonatorId, mine }: {
  cardRef: MutableRefObject<HTMLElement | null>
  // false while the next card is drawn: the one on screen is the last pairing's
  ready: boolean
  // the image's file name, before "-card.png"
  name: string
  resonatorId: string
  // customize is the owner's, signed in: a look is stored on the account
  mine: boolean
}) {
  const { toast, me } = useScope()
  const customize = mine && Boolean(me?.account)
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState<{ action: Action; phase: 'busy' | 'done' } | null>(null)
  const label = useRef<HTMLSpanElement | null>(null)
  const more = useRef<HTMLSpanElement | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const toggle = () => {
    const lbl = label.current, acts = more.current
    const next = !open
    if (lbl && acts) {
      lbl.style.width = `${next ? lbl.scrollWidth : 0}px`
      acts.style.width = `${next ? 0 : acts.scrollWidth}px`
      void acts.offsetWidth
      lbl.style.width = `${next ? 0 : lbl.scrollWidth}px`
      acts.style.width = `${next ? acts.scrollWidth : 0}px`
    }
    setOpen(next)
  }

  const take = async (action: Action) => {
    const card = cardRef.current
    if (!card || run || !ready) return
    setRun({ action, phase: 'busy' })
    try {
      if (action === 'copy') {
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error(said.copyUnsupported)
        // the clipboard takes the png while it renders, so the click still counts as the gesture
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardPng(card) })])
      } else {
        const blob = await cardPng(card)
        const { downloadBuildCard } = await import('@/modules/simulation/surfaces/showcase/captureBuildCard.ts')
        downloadBuildCard(blob, name)
      }
      setRun({ action, phase: 'done' })
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setRun(null), 1700)
    } catch (error) {
      setRun(null)
      toast(error instanceof Error ? error.message : said.captureFailed, true)
    }
  }

  const seg = (action: Action, Glyph: ComponentType<{ className?: string }>) => {
    const state = run?.action === action ? run.phase : null
    return (
      <button type="button" className={`cfd-seg${state ? ` ${state}` : ''}`} aria-label={WORDS[action].label} tabIndex={open ? 0 : -1}
        disabled={(!!run && !state) || (!ready && !state)} onClick={() => void take(action)}>
        <span className="cfd-a"><Glyph className="cfd-i" />{state === 'busy' ? WORDS[action].busy : WORDS[action].rest}</span>
        <span className="cfd-b" aria-hidden="true"><Check className="cfd-i" />{WORDS[action].done}</span>
      </button>
    )
  }

  return (
    <div className={`cfd${open ? ' open' : ''}`} onClick={(event) => event.stopPropagation()}>
      <button type="button" className="cfd-seg cfd-head" aria-expanded={open} aria-label={open ? 'Close card image actions' : 'Card image actions'} onClick={toggle}>
        <span className="cfd-a"><ImageIcon className="cfd-i" />
          <span ref={label} className="cfd-lbl">Card image<b>992 &times; 720</b></span>
          <ChevronDown className="cfd-i cfd-chev" /></span>
      </button>
      <span ref={more} className="cfd-more" aria-hidden={!open}>
        {customize ? (
          <button type="button" className="cfd-seg" aria-label="Customize card" tabIndex={open ? 0 : -1} onClick={() => openLooks(resonatorId)}>
            <span className="cfd-a"><SlidersHorizontal className="cfd-i" />Customize</span>
          </button>
        ) : null}
        {seg('capture', TbCameraDown)}
        {seg('copy', Clipboard)}
      </span>
    </div>
  )
}
