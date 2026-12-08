/*
  Author: Runor Ewhro
  description: a board's picture behind its head; BallDial places it and clears it as the picture opens.
*/

import { useEffect, useState } from 'react'
import type { BoardScene } from '../../model/format'

const FADE_MS = 700

interface Shown { id: number; scene: BoardScene; up: boolean }

// the full-size picture is fetched the first time it opens
export function BoardBackdrop({ scene, open, onError }: { scene: BoardScene; open: boolean; onError: () => void }) {
  const [stack, setStack] = useState<Shown[]>([{ id: 0, scene, up: false }])
  const [full, setFull] = useState(false)
  const [sharp, setSharp] = useState(false)
  const top = stack[stack.length - 1]
  if (top.scene !== scene) {
    setStack([...stack.filter((s) => s.up), { id: top.id + 1, scene, up: false }])
    setFull(false)
    setSharp(false)
  }
  if (open && !full) setFull(true)
  const covers = top.up && stack.length > 1
  useEffect(() => {
    if (!covers) return
    const t = window.setTimeout(() => setStack((s) => s.slice(-1)), FADE_MS + 60)
    return () => window.clearTimeout(t)
  }, [covers, top.id])
  const up = (id: number) => setStack((s) => s.map((x) => x.id === id ? { ...x, up: true } : x))
  return (
    <div className="lns" aria-hidden>
      {stack.map((s) => <img key={s.id} className={`${s.up ? 'up' : ''}${s === top ? '' : ' was'}`} src={s.scene.src} width={s.scene.w} height={s.scene.h} alt="" decoding="async"
        onLoad={() => up(s.id)} onError={s === top ? onError : undefined} />)}
      {full ? <img className={`lns-f${sharp ? ' up' : ''}`} src={scene.full} width={scene.w} height={scene.h} alt="" decoding="async" onLoad={() => setSharp(true)} /> : null}
      <i />
    </div>
  )
}
