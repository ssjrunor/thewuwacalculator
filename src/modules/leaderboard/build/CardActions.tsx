/*
  Author: Runor Ewhro
  description: the card image actions of an opened build: customize (the look editor), capture and copy, after the
               build comparison's switch when the open scenario has a score.
*/

import { useEffect, useMemo, useRef, useState, type ComponentType, type MutableRefObject } from 'react'
import { Check, ChevronDown, Clipboard, Image as ImageIcon, Scale, SlidersHorizontal } from 'lucide-react'
import { TbCameraDown } from 'react-icons/tb'
import { useScope } from '../core/scope'
import { openLooks } from '../viewer/looks'
import { messages, notify } from '../core/toasts'
import { useMenuContributions } from '@/application/context-menu/AppContextMenu'
import type { MenuContribution } from '@/application/context-menu/menuContributions'

type Action = 'capture' | 'copy'
const WORDS: Record<Action, { rest: string; busy: string; done: string; label: string }> = {
  capture: { rest: 'Capture', busy: 'Capturing', done: 'Captured', label: 'Capture card' },
  copy: { rest: 'Copy', busy: 'Copying', done: 'Copied', label: 'Copy card image' },
}

// a png of the drawn card, captured after the next frame has painted
async function cardPng(card: HTMLElement): Promise<Blob> {
  const { renderBuildCardPng } = await import('@/modules/simulation/api/cardCapture')
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  return renderBuildCardPng(card)
}

export function CardActions({ cardRef, ready, name, resonatorId, mine, compare }: {
  cardRef: MutableRefObject<HTMLElement | null>
  // false while the next card is drawn, when the screen still shows the last pairing's
  ready: boolean
  // the image's file name, before "-card.png"
  name: string
  resonatorId: string
  // customize is for a signed-in owner, because a look is stored on the account
  mine: boolean
  // the build comparison's switch, absent for a scenario without a score
  compare?: { on: boolean; toggle: () => void }
}) {
  const { me } = useScope()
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
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error(messages.copyUnsupported)
        // pass the png to the clipboard as a promise, so the write starts within the click gesture
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardPng(card) })])
      } else {
        const blob = await cardPng(card)
        const { downloadBuildCard } = await import('@/modules/simulation/api/cardCapture')
        downloadBuildCard(blob, name)
      }
      setRun({ action, phase: 'done' })
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setRun(null), 1700)
    } catch (error) {
      setRun(null)
      notify(error instanceof Error ? error.message : messages.captureFailed, true)
    }
  }

  // the card's context menu (BuildDetail's ContextTrigger, with this card's ref as its context), with the same actions
  // and their button states
  const latest = useRef(take)
  useEffect(() => { latest.current = take })
  const busy = Boolean(run) || !ready
  const menu = useMemo<MenuContribution<MutableRefObject<HTMLElement | null>>[]>(() => [{
    id: 'card-image', group: 'card',
    when: (ref) => ref === cardRef,
    build: () => [
      { id: 'card:copy', label: WORDS.copy.label, icon: <Clipboard size="1em" />, disabled: busy, onSelect: () => void latest.current('copy') },
      { id: 'card:capture', label: WORDS.capture.label, icon: <TbCameraDown size="1em" />, disabled: busy, onSelect: () => void latest.current('capture') },
      ...(customize ? [{ id: 'card:looks', label: 'Customize card', icon: <SlidersHorizontal size="1em" />, onSelect: () => openLooks(resonatorId) }] : []),
    ],
  }], [busy, cardRef, customize, resonatorId])
  useMenuContributions('lb.card', menu)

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
      {compare ? (
        <button type="button" className={`cfd-seg cfd-cmp${compare.on ? ' on' : ''}`} aria-pressed={compare.on} onClick={compare.toggle}>
          <span className="cfd-a" aria-hidden={compare.on}><Scale className="cfd-i" />Benchmarks</span>
          <span className="cfd-b" aria-hidden={!compare.on}><ImageIcon className="cfd-i" />Back to card</span>
        </button>
      ) : null}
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
